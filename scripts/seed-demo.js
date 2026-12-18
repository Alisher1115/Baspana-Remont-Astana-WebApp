// npm run seed:demo [-- --force]
// Демо-данные (§12): владелец Азина, 3 клиента, 4 объекта в Астане, записи в целых тенге, фото чеков.
// Если в базе уже есть пользователи — выход без изменений; --force очищает базу и папку фото и заполняет заново.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openDb, tx } from '../server/db.js';
import { createUser } from '../server/auth/users.js';
import { createInvite } from '../server/auth/invites.js';
import { FILE_NAME_RE, copyIntoUploads, parseJpeg } from '../server/attachments.js';
import { loadDotEnv, resolveDbPath, resolvePublicUrl, resolveUploadDir } from '../server/env.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PHOTO_SOURCE = path.join(ROOT, 'server', 'assets', 'logo-pdf.jpg');

let args;
try {
  ({ values: args } = parseArgs({ options: { force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, strict: true }));
} catch (err) {
  console.error(`${err.message}\nИспользование: npm run seed:demo [-- --force]`);
  process.exit(1);
}
if (args.help) {
  console.log('Использование: npm run seed:demo [-- --force]\n  --force  очистить базу и папку фото и заполнить заново');
  process.exit(0);
}

loadDotEnv();
const dbPath = resolveDbPath(process.env.DB_PATH);
if (dbPath === ':memory:') {
  console.error('DB_PATH=:memory: — демо-данные некуда сохранить. Укажите файл, например ./data/app.db');
  process.exit(1);
}
const uploadDir = resolveUploadDir(process.env, dbPath);
const publicUrl = resolvePublicUrl(process.env);
const db = openDb(dbPath);

// ---------------------------------------------------------------------------
// Даты: относительно сегодняшнего дня, чтобы демо выглядело свежим.

const DAY = 24 * 60 * 60 * 1000;
const today = new Date();
const pad = (n) => String(n).padStart(2, '0');
/** Локальная дата N дней назад: YYYY-MM-DD. */
function daysAgo(n) {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** Метка времени N дней назад (UTC ISO); не позже текущего момента. */
function stampAgo(n, hourUtc = 6) {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - n, hourUtc));
  return new Date(Math.min(d.getTime(), Date.now() - 60 * 1000)).toISOString();
}

// ---------------------------------------------------------------------------
// Данные. Суммы — целые тенге. photos — сколько «фото чеков» приложить.

const CLIENTS = [
  { key: 'aigerim', name: 'Айгерим Сапарова', email: 'aigerim@example.com', phone: '+7 701 234 56 78', lang: 'ru' },
  { key: 'nurlan', name: 'Нұрлан Жақыпов', email: 'nurlan@example.com', phone: '+7 702 345 67 89', lang: 'kk' },
  { key: 'olga', name: 'Ольга Ким', email: 'olga@example.com', phone: '+7 705 456 78 90', lang: 'ru' },
];

const OBJECTS = [
  {
    // Пример из ТЗ: внесено 2 500 000 ₸, расход 1 000 000 ₸ «Сухие смеси» → остаток 1 500 000 ₸.
    title: 'ЖК «Есиль Парк», кв. 87',
    address: 'Астана, район Есиль, ул. Сыганак, 18',
    client: 'aigerim',
    status: 'active',
    createdDaysAgo: 40,
    // Клиент открывал объект 10 дней назад: новые записи после этого получат отметку «Новое»,
    // а запись с фото, добавленным позже, — «Изменено».
    seenDaysAgo: 10,
    entries: [
      { kind: 'income', amount: 1_000_000, days: 36, description: 'Предоплата' },
      { kind: 'income', amount: 600_000, days: 30, description: 'Второй платёж' },
      { kind: 'expense', amount: 1_000_000, days: 27, description: 'Сухие смеси', photos: 2, updatedDaysAgo: 3 },
      { kind: 'income', amount: 400_000, days: 20, description: 'Оплата черновых работ' },
      { kind: 'income', amount: 300_000, days: 12, description: 'Доплата за материалы' },
      { kind: 'income', amount: 200_000, days: 4, description: 'Оплата за электрику' },
    ],
  },
  {
    // Перерасход: внесено 3 000 000 ₸, потрачено 3 300 000 ₸ → −300 000 ₸.
    title: 'ЖК «Алтын Орда», кв. 14',
    address: 'Астана, район Алматы, пр. Тауелсиздик, 34',
    client: 'nurlan',
    status: 'active',
    createdDaysAgo: 50,
    entries: [
      { kind: 'income', amount: 2_000_000, days: 48, description: 'Предоплата' },
      { kind: 'expense', amount: 1_450_000, days: 44, description: 'Плитка для ванной и кухни', photos: 1 },
      { kind: 'expense', amount: 620_000, days: 38, description: 'Электрика: кабель, автоматы, розетки' },
      { kind: 'income', amount: 1_000_000, days: 30, description: 'Второй платёж' },
      { kind: 'expense', amount: 900_000, days: 21, description: 'Работа бригады: стяжка и штукатурка' },
      { kind: 'expense', amount: 280_000, days: 9, description: 'Сантехника' },
      { kind: 'expense', amount: 50_000, days: 2, description: 'Доставка материалов' },
    ],
  },
  {
    title: 'Частный дом на Жансугурова',
    address: 'Астана, район Сарыарка, ул. Жансугурова, 52',
    client: 'olga',
    status: 'active',
    createdDaysAgo: 60,
    entries: [
      { kind: 'income', amount: 2_500_000, days: 58, description: 'Предоплата' },
      { kind: 'expense', amount: 780_000, days: 55, description: 'Сухие смеси' },
      { kind: 'expense', amount: 540_000, days: 47, description: 'Электрика', photos: 1 },
      { kind: 'expense', amount: 45_000, days: 46, description: 'Доставка' },
      { kind: 'income', amount: 1_500_000, days: 33, description: 'Второй платёж' },
      { kind: 'expense', amount: 960_000, days: 25, description: 'Плитка' },
      { kind: 'expense', amount: 700_000, days: 14, description: 'Работа бригады: плиточные работы' },
      { kind: 'expense', amount: 215_000, days: 6, description: 'Грунтовка и краска' },
    ],
  },
  {
    title: 'ЖК «Нурлы Жол», кв. 203',
    address: 'Астана, район Есиль, ул. Кабанбай батыра, 11',
    client: 'olga',
    status: 'done',
    createdDaysAgo: 130,
    entries: [
      { kind: 'income', amount: 1_200_000, days: 125, description: 'Предоплата' },
      { kind: 'expense', amount: 310_000, days: 121, description: 'Сухие смеси' },
      { kind: 'expense', amount: 520_000, days: 110, description: 'Плитка' },
      { kind: 'expense', amount: 35_000, days: 109, description: 'Доставка' },
      { kind: 'expense', amount: 850_000, days: 96, description: 'Работа бригады' },
      { kind: 'expense', amount: 60_000, days: 92, description: 'Затирка и плиточный клей' },
      { kind: 'income', amount: 600_000, days: 90, description: 'Окончательный расчёт' },
    ],
  },
];

// ---------------------------------------------------------------------------

function clearUploads() {
  let names = [];
  try {
    names = fs.readdirSync(uploadDir);
  } catch {
    return;
  }
  for (const name of names) {
    // Только наши файлы: <32 hex>.jpg и временные .<…>.tmp — чужое в папке не трогаем.
    if (FILE_NAME_RE.test(name) || /^\.[0-9a-f]{32}\.jpg(\.[0-9a-f]+)?\.tmp$/.test(name)) {
      fs.rmSync(path.join(uploadDir, name), { force: true });
    }
  }
}

function clearDatabase() {
  tx(db, () => {
    for (const table of [
      'notification_events',
      'object_views',
      'attachments',
      'entries',
      'objects',
      'sessions',
      'invites',
      'oauth_flows',
      'identities',
      'users',
    ]) {
      db.exec(`DELETE FROM ${table}`);
    }
  });
}

const userCount = Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
if (userCount > 0 && !args.force) {
  console.log(`В базе уже есть пользователи (${userCount}) — демо-данные не добавлены.`);
  console.log('Чтобы очистить базу и папку фото и заполнить заново: npm run seed:demo -- --force');
  db.close();
  process.exit(0);
}

const photoSize = parseJpeg(fs.readFileSync(PHOTO_SOURCE));
if (!photoSize) {
  console.error(`Не удалось прочитать ${PHOTO_SOURCE}`);
  process.exit(1);
}
const photoBytes = fs.statSync(PHOTO_SOURCE).size;

if (args.force) {
  clearDatabase();
  clearUploads();
}

const copied = [];
let summary;
try {
  summary = tx(db, () => {
    const admin = createUser(db, { role: 'admin', name: 'Азина', email: 'azina@example.com', phone: '+7 700 100 20 30' });
    const clients = {};
    for (const c of CLIENTS) clients[c.key] = createUser(db, { role: 'client', name: c.name, email: c.email, phone: c.phone, lang: c.lang });

    const insertObject = db.prepare(
      'INSERT INTO objects (title, address, client_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insertEntry = db.prepare(
      `INSERT INTO entries (object_id, kind, amount, entry_date, description, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertAttachment = db.prepare(
      'INSERT INTO attachments (entry_id, file_name, size, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insertView = db.prepare('INSERT INTO object_views (user_id, object_id, seen_at) VALUES (?, ?, ?)');
    const touch = db.prepare('UPDATE objects SET updated_at = ? WHERE id = ?');

    const lines = [];
    for (const o of OBJECTS) {
      const client = clients[o.client];
      const created = stampAgo(o.createdDaysAgo);
      const objectId = Number(insertObject.run(o.title, o.address, client.id, o.status, created, created).lastInsertRowid);
      let lastStamp = created;
      let income = 0;
      let expense = 0;
      for (const e of o.entries) {
        const createdAt = stampAgo(e.days);
        const updatedAt = e.updatedDaysAgo != null ? stampAgo(e.updatedDaysAgo, 9) : createdAt;
        const entryId = Number(
          insertEntry.run(objectId, e.kind, e.amount, daysAgo(e.days), e.description, admin.id, createdAt, updatedAt).lastInsertRowid,
        );
        for (let i = 0; i < (e.photos || 0); i += 1) {
          const fileName = copyIntoUploads(uploadDir, PHOTO_SOURCE);
          copied.push(fileName);
          insertAttachment.run(entryId, fileName, photoBytes, photoSize.width, photoSize.height, updatedAt);
        }
        if (updatedAt > lastStamp) lastStamp = updatedAt;
        if (e.kind === 'income') income += e.amount;
        else expense += e.amount;
      }
      touch.run(lastStamp, objectId);
      if (o.seenDaysAgo != null) insertView.run(client.id, objectId, stampAgo(o.seenDaysAgo, 12));
      const fmt = (n) => `${n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('ru-RU').replace(/\s/g, ' ')} ₸`;
      lines.push(
        `  ${o.title} (${client.name}${o.status === 'done' ? ', завершён' : ''}): ` +
          `внесено ${fmt(income)} − потрачено ${fmt(expense)} = остаток ${fmt(income - expense)}`,
      );
    }
    const invite = createInvite(db, publicUrl, admin.id);
    return { admin, clients, lines, invite };
  });
} catch (err) {
  // Транзакция откатилась — убираем скопированные фото.
  for (const name of copied) fs.rmSync(path.join(uploadDir, name), { force: true });
  db.close();
  console.error(`Не удалось заполнить демо-данные: ${err.message}`);
  process.exit(1);
}
db.close();

console.log(`Демо-данные добавлены в ${dbPath}`);
console.log(`Фото чеков: ${copied.length} файла(ов) в ${uploadDir}`);
console.log('');
console.log(`Владелец: ${summary.admin.name} <${summary.admin.email}>`);
console.log(`Клиенты: ${CLIENTS.map((c) => `${c.name} <${c.email}>${c.lang === 'kk' ? ' (қазақша)' : ''}`).join(', ')}`);
console.log('Объекты:');
for (const line of summary.lines) console.log(line);
console.log('');
console.log('Запустите с DEV_LOGIN=1 и войдите на /login под любым демо-пользователем.');
console.log('Ссылка-приглашение владельца (действует 14 дней, срабатывает один раз):');
console.log(`  ${summary.invite.url}`);
