// Сессии: токен в cookie sid, в БД — только sha256 (§5.4).
import { nowIso, isoIn, systemClock } from '../db.js';
import { parseCookies, serializeCookie } from '../http.js';
import { randomToken, sha256hex } from './tokens.js';

export const SESSION_COOKIE = 'sid';
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // секунд

/** Создаёт сессию, возвращает строку Set-Cookie. */
export function createSession(db, userId, secure, clock = systemClock) {
  const token = randomToken(32);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(sha256hex(token), userId, isoIn(SESSION_MAX_AGE * 1000, clock), nowIso(clock));
  return sessionCookie(token, secure);
}

export function sessionCookie(token, secure) {
  return serializeCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_MAX_AGE,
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

/** Пользователь текущей сессии (строка users) или null; просроченные сессии не принимаются. */
export function getSessionUser(db, req, clock = systemClock) {
  const token = sessionToken(req);
  if (!token) return null;
  return (
    db
      .prepare(
        `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(sha256hex(token), nowIso(clock)) || null
  );
}

/** Удаляет сессию из cookie запроса (если есть). */
export function deleteRequestSession(db, req) {
  const token = sessionToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256hex(token));
}

export function deleteUserSessions(db, userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}
