// Пользователи: создание, поиск, проверка уникальности почты, JSON-представление (§6).
import { nowIso, systemClock } from '../db.js';
import { HttpError } from '../http.js';
import * as v from '../validate.js';

/** User = { id, name, email, role, lang, notify } */
export function userJson(row) {
  return {
    id: Number(row.id),
    name: row.name,
    email: row.email ?? null,
    role: row.role,
    lang: row.lang === 'kk' ? 'kk' : 'ru',
    notify: Number(row.notify) === 1,
  };
}

export function getUserById(db, id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

export function findUserByEmail(db, email) {
  if (!email) return null;
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email) || null;
}

const emailTaken = () => new HttpError(409, 'email_taken', { field: 'email' });

/** 409 email_taken, если почта уже занята другим пользователем. */
export function assertUnique(db, { email }, exceptUserId = null) {
  if (!email) return;
  const other = findUserByEmail(db, email);
  if (other && Number(other.id) !== exceptUserId) throw emailTaken();
}

/** Нарушение UNIQUE в users → понятная 409. */
export function mapUniqueError(err) {
  const msg = String(err && err.message);
  if (/UNIQUE constraint failed: users\.email/i.test(msg)) return emailTaken();
  return err;
}

/**
 * Создаёт пользователя (синхронно). Данные проходят ту же валидацию, что и в API:
 * почта — в нижнем регистре, язык 'ru'|'kk' (по умолчанию 'ru'), notify — boolean (по умолчанию true).
 * Ошибка → HttpError.
 */
export function createUser(db, { role, name, email, phone, lang, notify } = {}, clock = systemClock) {
  if (role !== 'admin' && role !== 'client') throw new TypeError(`Неизвестная роль: ${role}`);
  const data = {
    name: v.name(name),
    email: v.email(email),
    phone: v.phone(phone),
    lang: lang == null ? 'ru' : v.lang(lang),
    notify: notify == null ? true : v.notify(notify),
  };
  assertUnique(db, data);
  const now = nowIso(clock);
  let info;
  try {
    info = db
      .prepare(
        `INSERT INTO users (role, name, email, phone, lang, notify, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(role, data.name, data.email, data.phone, data.lang, data.notify ? 1 : 0, now, now);
  } catch (err) {
    throw mapUniqueError(err);
  }
  return userJson(getUserById(db, Number(info.lastInsertRowid)));
}

/**
 * Куда реально уйдут письма: users.email, иначе почта последнего входа
 * (личность с почтой, по last_login_at). null — адреса нет.
 */
export function notifyAddress(db, userRow) {
  if (userRow.email) return userRow.email;
  const row = db
    .prepare(
      `SELECT email FROM identities
       WHERE user_id = ? AND email IS NOT NULL AND email <> ''
       ORDER BY last_login_at IS NULL, last_login_at DESC, id DESC LIMIT 1`,
    )
    .get(userRow.id);
  return row ? row.email : null;
}
