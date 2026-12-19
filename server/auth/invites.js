// Одноразовые ссылки-приглашения (§5.3).
import { nowIso, isoIn, systemClock, tx } from '../db.js';
import { randomToken, sha256hex } from './tokens.js';

export const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export function inviteUrl(publicUrl, token) {
  return `${publicUrl}/invite/${token}`;
}

/**
 * Создаёт приглашение (синхронно), удаляя прежние неиспользованные приглашения
 * этого пользователя. Возвращает { token, url, expiresAt }.
 */
export function createInvite(db, publicUrl, userId, clock = systemClock) {
  const token = randomToken(32);
  const now = nowIso(clock);
  const expiresAt = isoIn(INVITE_TTL_MS, clock);
  tx(db, () => {
    db.prepare('DELETE FROM invites WHERE user_id = ? AND used_at IS NULL').run(userId);
    db.prepare('INSERT INTO invites (token_hash, user_id, expires_at, used_at, created_at) VALUES (?, ?, ?, NULL, ?)')
      .run(sha256hex(token), userId, expiresAt, now);
  });
  return { token, url: inviteUrl(publicUrl, token), expiresAt };
}

/**
 * Действующее (не использованное, не просроченное) приглашение по хэшу токена.
 * user_role и user_notify — получит ли приглашённый письма о записях (подсказка про адрес отправителя, §5.3).
 */
export function findActiveInviteByHash(db, tokenHash, clock = systemClock) {
  if (!tokenHash) return null;
  return (
    db
      .prepare(
        `SELECT i.token_hash, i.user_id, i.expires_at, u.name AS user_name, u.role AS user_role, u.notify AS user_notify
         FROM invites i JOIN users u ON u.id = i.user_id
         WHERE i.token_hash = ? AND i.used_at IS NULL AND i.expires_at > ?`,
      )
      .get(tokenHash, nowIso(clock)) || null
  );
}

export function findActiveInvite(db, token, clock = systemClock) {
  if (typeof token !== 'string' || !token || token.length > 200) return null;
  return findActiveInviteByHash(db, sha256hex(token), clock);
}
