// Сессии: токен в cookie sid, в БД — только sha256 (§5.4).
// Клиент: 180 дней, скользящий срок — каждое посещение продлевает сессию (запись в БД не чаще раза в сутки).
// Владелец: 30 дней с момента входа, без продления.
import { nowIso, isoIn, systemClock } from '../db.js';
import { parseCookies, serializeCookie } from '../http.js';
import { randomToken, sha256hex } from './tokens.js';

export const SESSION_COOKIE = 'sid';
/** Сессия владельца (admin), секунд: 30 дней от входа. */
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
/** Сессия клиента, секунд: 180 дней от последнего посещения. */
export const CLIENT_SESSION_MAX_AGE = 180 * 24 * 60 * 60;
/** Продлевать сессию клиента не чаще, чем раз в столько секунд (сутки): без записи в БД на каждый запрос. */
export const SESSION_RENEW_INTERVAL = 24 * 60 * 60;

/** Способы входа, которые запоминаются в users.last_login_method (§13 «Клиенты»). */
const LOGIN_METHODS = new Set(['link', 'google']);

/** Срок сессии (секунд) по роли пользователя. */
export function sessionMaxAge(role) {
  return role === 'client' ? CLIENT_SESSION_MAX_AGE : SESSION_MAX_AGE;
}

/**
 * Создаёт сессию, возвращает строку Set-Cookie. Срок — по роли пользователя.
 * method ('link' | 'google') — запомнить время и способ входа у пользователя; dev-вход его не передаёт.
 */
export function createSession(db, userId, secure, clock = systemClock, { method } = {}) {
  const token = randomToken(32);
  const user = db.prepare('SELECT role FROM users WHERE id = ?').get(userId);
  const maxAge = sessionMaxAge(user && user.role);
  const now = nowIso(clock);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(sha256hex(token), userId, isoIn(maxAge * 1000, clock), now);
  if (LOGIN_METHODS.has(method)) {
    db.prepare('UPDATE users SET last_login_at = ?, last_login_method = ? WHERE id = ?').run(now, method, userId);
  }
  return sessionCookie(token, secure, maxAge);
}

export function sessionCookie(token, secure, maxAge = SESSION_MAX_AGE) {
  return serializeCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge,
    secure,
  });
}

export function clearSessionCookie(secure) {
  return serializeCookie(SESSION_COOKIE, '', { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 0, secure });
}

export function sessionToken(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  return typeof token === 'string' && token.length > 0 && token.length <= 200 ? token : null;
}

/**
 * Сессия запроса → { user (строка users), cookie } или null; просроченные сессии не принимаются.
 * Сессия владельца действует не дольше 30 дней от входа (даже если создана, когда он был клиентом).
 * Сессия клиента продлевается до 180 дней от «сейчас», если с прошлого продления прошли сутки:
 * тогда cookie — новый Set-Cookie с тем же токеном и Max-Age, иначе null.
 */
export function authenticate(db, req, secure, clock = systemClock) {
  const token = sessionToken(req);
  if (!token) return null;
  const hash = sha256hex(token);
  const nowDate = clock();
  const now = nowDate.toISOString();
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires_at, s.created_at AS session_created_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(hash, now);
  if (!row) return null;
  const { session_expires_at: expiresAt, session_created_at: createdAt, ...user } = row;
  const nowMs = nowDate.getTime();
  if (user.role !== 'client') {
    if (Date.parse(createdAt) + SESSION_MAX_AGE * 1000 <= nowMs) return null;
    return { user, cookie: null };
  }
  let cookie = null;
  // Срок истекает раньше, чем «через 180 дней минус сутки», — значит, продлевали больше суток назад.
  if (Date.parse(expiresAt) <= nowMs + (CLIENT_SESSION_MAX_AGE - SESSION_RENEW_INTERVAL) * 1000) {
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
      .run(new Date(nowMs + CLIENT_SESSION_MAX_AGE * 1000).toISOString(), hash);
    cookie = sessionCookie(token, secure, CLIENT_SESSION_MAX_AGE);
  }
  return { user, cookie };
}

/** Удаляет сессию из cookie запроса (если есть). */
export function deleteRequestSession(db, req) {
  const token = sessionToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256hex(token));
}

export function deleteUserSessions(db, userId) {
  return Number(db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId).changes);
}
