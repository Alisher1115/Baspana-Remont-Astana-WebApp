// Случайные токены, хэши и сравнение за постоянное время.
import crypto from 'node:crypto';

/** n случайных байт в base64url (по умолчанию 32). */
export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** sha256 в hex — так токены хранятся в БД. */
export function sha256hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/** sha256 в base64url (PKCE S256). */
export function sha256b64url(value) {
  return crypto.createHash('sha256').update(String(value), 'ascii').digest('base64url');
}

/** Сравнение строк без утечки по времени; разная длина → false. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
