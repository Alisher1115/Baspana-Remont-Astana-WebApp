// Открытие SQLite, PRAGMA и миграции по PRAGMA user_version (§4).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// Каждая миграция — один шаг user_version: MIGRATIONS[0] переводит базу с 0 на 1 и т. д.
// Рабочая база уже есть: прежние шаги не меняются, новые изменения — только новым шагом в конце,
// без потери строк (ALTER TABLE … ADD COLUMN, перенос данных) и без выхода пользователей из кабинета.
export const MIGRATIONS = Object.freeze([
  `
  CREATE TABLE users (
    id                INTEGER PRIMARY KEY,
    role              TEXT NOT NULL CHECK (role IN ('admin','client')),
    name              TEXT NOT NULL,
    email             TEXT COLLATE NOCASE,
    phone             TEXT NOT NULL DEFAULT '',
    lang              TEXT NOT NULL DEFAULT 'ru' CHECK (lang IN ('ru','kk')),
    notify            INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0,1)),
    notify_token_hash TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
  );
  CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
  CREATE UNIQUE INDEX users_notify_token ON users(notify_token_hash) WHERE notify_token_hash IS NOT NULL;

  CREATE TABLE identities (
    id            INTEGER PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider      TEXT NOT NULL CHECK (provider IN ('google')),
    subject       TEXT NOT NULL,
    email         TEXT,
    created_at    TEXT NOT NULL,
    last_login_at TEXT,
    UNIQUE (provider, subject)
  );
  CREATE INDEX identities_user ON identities(user_id);

  CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    used_at    TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX invites_user ON invites(user_id);

  CREATE TABLE oauth_flows (
    state_hash    TEXT PRIMARY KEY,
    provider      TEXT NOT NULL,
    code_verifier TEXT,
    nonce         TEXT,
    next_path     TEXT NOT NULL DEFAULT '/',
    invite_hash   TEXT,
    expires_at    TEXT NOT NULL,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE objects (
    id         INTEGER PRIMARY KEY,
    title      TEXT NOT NULL,
    address    TEXT NOT NULL DEFAULT '',
    client_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX objects_client ON objects(client_id);

  -- AUTOINCREMENT: id удалённой записи не достаётся новой (устаревшая вкладка не поправит чужую запись).
  CREATE TABLE entries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    object_id   INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('income','expense')),
    amount      INTEGER NOT NULL CHECK (amount > 0),
    entry_date  TEXT NOT NULL,
    description TEXT NOT NULL,
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX entries_object ON entries(object_id, entry_date);

  -- AUTOINCREMENT: адрес /api/attachments/<id> никогда не переиспользуется, иначе браузер
  -- (Cache-Control: private, max-age=86400) показал бы удалённый чек вместо нового.
  CREATE TABLE attachments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id   INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    file_name  TEXT NOT NULL UNIQUE,
    size       INTEGER NOT NULL,
    width      INTEGER NOT NULL,
    height     INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX attachments_entry ON attachments(entry_id);

  CREATE TABLE object_views (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    object_id INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    seen_at   TEXT NOT NULL,
    PRIMARY KEY (user_id, object_id)
  );
  CREATE INDEX object_views_object ON object_views(object_id);

  CREATE TABLE notification_events (
    id         INTEGER PRIMARY KEY,
    client_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    object_id  INTEGER REFERENCES objects(id) ON DELETE CASCADE,
    entry_id   INTEGER,
    type       TEXT NOT NULL CHECK (type IN ('entry_created','entry_updated','entry_deleted','photo_added')),
    payload    TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','skipped','failed')),
    attempts   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    sent_at    TEXT
  );
  CREATE INDEX notification_pending ON notification_events(status, client_id);
  CREATE INDEX notification_object ON notification_events(object_id);

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  -- Служебные значения экземпляра. unsubscribe_secret — ключ HMAC для постоянных ссылок отписки (§8.2).
  CREATE TABLE app_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 2: вход по ссылке (§5.3). Когда и как пользователь вошёл последний раз — для карточки клиента (§13).
  // Сессии и ссылки не трогаются: уже выданные cookie и отправленные ссылки продолжают работать.
  // Для тех, кто уже входил через Google, время берётся из identities.last_login_at.
  `
  ALTER TABLE users ADD COLUMN last_login_at TEXT;
  ALTER TABLE users ADD COLUMN last_login_method TEXT CHECK (last_login_method IN ('link','google'));
  UPDATE users
     SET last_login_at = (SELECT MAX(i.last_login_at) FROM identities i WHERE i.user_id = users.id),
         last_login_method = 'google'
   WHERE EXISTS (SELECT 1 FROM identities i WHERE i.user_id = users.id AND i.last_login_at IS NOT NULL);
  `,
]);

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Системные часы. Экземпляр приложения может подменить их (createApp({ now })). */
export const systemClock = () => new Date();

/** Текущее время — ISO-строка UTC. */
export function nowIso(clock = systemClock) {
  return clock().toISOString();
}

/** ISO-строка UTC через ms миллисекунд от текущего момента. */
export function isoIn(ms, clock = systemClock) {
  return new Date(clock().getTime() + ms).toISOString();
}

/** Открывает базу: создаёт папку для файла, включает внешние ключи и WAL, применяет недостающие миграции. */
export function openDb(dbPath) {
  if (!dbPath) throw new Error('dbPath обязателен');
  const inMemory = isMemoryPath(dbPath);
  if (!inMemory) fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    if (!inMemory) db.exec('PRAGMA journal_mode = WAL');
    migrate(db);
  } catch (err) {
    try { db.close(); } catch { /* уже закрыта */ }
    throw err;
  }
  return db;
}

export function isMemoryPath(dbPath) {
  return dbPath === ':memory:' || String(dbPath).startsWith('file::memory:');
}

function userVersion(db) {
  return Number(db.prepare('PRAGMA user_version').get().user_version);
}

/** Идемпотентно доводит схему до SCHEMA_VERSION. */
export function migrate(db) {
  if (userVersion(db) >= SCHEMA_VERSION) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    // Перечитываем внутри транзакции: другой процесс мог успеть мигрировать.
    let version = userVersion(db);
    while (version < SCHEMA_VERSION) {
      db.exec(MIGRATIONS[version]);
      version += 1;
      db.exec(`PRAGMA user_version = ${version}`);
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* транзакция уже откатилась */ }
    throw err;
  }
}

// Глубина вложенности транзакций по соединению: вложенный tx() выполняется
// внутри внешней транзакции, не открывая новую.
const txDepth = new WeakMap();

/** Выполняет fn в транзакции BEGIN/COMMIT/ROLLBACK. fn — синхронная. */
export function tx(db, fn) {
  const depth = txDepth.get(db) || 0;
  if (depth > 0) {
    txDepth.set(db, depth + 1);
    try {
      return fn();
    } finally {
      txDepth.set(db, depth);
    }
  }
  db.exec('BEGIN IMMEDIATE');
  txDepth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* уже откатилась */ }
    throw err;
  } finally {
    txDepth.set(db, 0);
  }
}
