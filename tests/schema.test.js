// Схема SQLite: таблицы и столбцы §4, ограничения CHECK, PRAGMA, идемпотентные миграции.
// Контракт: docs/SPEC.md (v2) §4, §11.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start, loadCreateApp } from './helpers.js';

const SCHEMA = {
  users: ['id', 'role', 'name', 'email', 'phone', 'lang', 'notify', 'notify_token_hash', 'created_at', 'updated_at'],
  identities: ['id', 'user_id', 'provider', 'subject', 'email', 'created_at', 'last_login_at'],
  invites: ['token_hash', 'user_id', 'expires_at', 'used_at', 'created_at'],
  oauth_flows: ['state_hash', 'provider', 'code_verifier', 'nonce', 'next_path', 'invite_hash', 'expires_at', 'created_at'],
  objects: ['id', 'title', 'address', 'client_id', 'status', 'created_at', 'updated_at'],
  entries: ['id', 'object_id', 'kind', 'amount', 'entry_date', 'description', 'created_by', 'created_at', 'updated_at'],
  attachments: ['id', 'entry_id', 'file_name', 'size', 'width', 'height', 'created_at'],
  object_views: ['user_id', 'object_id', 'seen_at'],
  notification_events: ['id', 'client_id', 'object_id', 'entry_id', 'type', 'payload', 'status', 'attempts', 'created_at', 'sent_at'],
  sessions: ['token_hash', 'user_id', 'expires_at', 'created_at'],
};

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

describe('схема БД (§4)', () => {
  it('все таблицы и столбцы на месте; следов Instagram нет', async (t) => {
    const ctx = await start();
    t.after(ctx.close);
    for (const [table, cols] of Object.entries(SCHEMA)) {
      const actual = columns(ctx.db, table);
      assert.ok(actual.length > 0, `таблица ${table}`);
      const missing = cols.filter((c) => !actual.includes(c));
      assert.deepEqual(missing, [], `столбцы ${table}`);
    }
    assert.ok(!columns(ctx.db, 'users').includes('instagram'), 'users.instagram удалён');
    assert.ok(!columns(ctx.db, 'identities').includes('username'), 'identities.username удалён');
  });

  it('PRAGMA foreign_keys = ON, user_version > 0', async (t) => {
    const ctx = await start();
    t.after(ctx.close);
    assert.equal(ctx.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.ok(ctx.db.prepare('PRAGMA user_version').get().user_version > 0);
  });

  it('CHECK: provider только google; lang ru|kk; notify 0|1; типы и статусы событий', async (t) => {
    const ctx = await start();
    t.after(ctx.close);
    const u = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@example.com' });
    const now = new Date().toISOString();
    const ins = ctx.db.prepare('INSERT INTO identities (user_id, provider, subject, email, created_at) VALUES (?, ?, ?, ?, ?)');
    ins.run(u.id, 'google', 'g-1', null, now);
    assert.throws(() => ins.run(u.id, 'apple', 'a-1', null, now), 'provider apple запрещён');
    assert.throws(() => ins.run(u.id, 'instagram', 'ig-1', null, now), 'provider instagram запрещён');
    assert.throws(() => ctx.db.prepare("UPDATE users SET lang = 'en' WHERE id = ?").run(u.id), 'lang en запрещён');
    assert.throws(() => ctx.db.prepare('UPDATE users SET notify = 2 WHERE id = ?').run(u.id), 'notify 2 запрещён');
    const ev = ctx.db.prepare(
      "INSERT INTO notification_events (client_id, object_id, entry_id, type, payload, status, created_at) VALUES (?, NULL, NULL, ?, '{}', ?, ?)",
    );
    for (const type of ['entry_created', 'entry_updated', 'entry_deleted', 'photo_added']) ev.run(u.id, type, 'pending', now);
    assert.throws(() => ev.run(u.id, 'object_deleted', 'pending', now), 'неизвестный тип события');
    for (const status of ['sent', 'skipped', 'failed']) ev.run(u.id, 'entry_created', status, now);
    assert.throws(() => ev.run(u.id, 'entry_created', 'queued', now), 'неизвестный статус события');
    const row = ctx.db.prepare('SELECT attempts FROM notification_events LIMIT 1').get();
    assert.equal(row.attempts, 0, 'attempts по умолчанию 0');
  });

  it('миграции идемпотентны: повторный запуск на том же файле БД сохраняет данные', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baspana-db-'));
    const dbPath = path.join(dir, 'nested', 'app.db');
    const opts = { dbPath, uploadDir: path.join(dir, 'uploads'), outboxDir: path.join(dir, 'outbox') };
    const createApp = await loadCreateApp();
    const opened = [];
    try {
      const a = createApp(opts);
      opened.push(a);
      const u = a.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@example.com', lang: 'kk' });
      const version = a.db.prepare('PRAGMA user_version').get().user_version;
      opened.pop();
      await a.close();
      assert.ok(fs.existsSync(dbPath), 'папка для файла БД создаётся');

      const b = createApp(opts);
      opened.push(b);
      assert.equal(b.db.prepare('PRAGMA user_version').get().user_version, version);
      const row = b.db.prepare('SELECT name, lang, notify FROM users WHERE id = ?').get(u.id);
      assert.deepEqual({ ...row }, { name: 'Айгерим', lang: 'kk', notify: 1 });
      assert.equal(b.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    } finally {
      for (const app of opened) await app.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    }
  });
});
