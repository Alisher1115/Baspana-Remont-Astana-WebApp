// Одноразовые ссылки для входа (§5.3). В коде и БД исторически — «приглашения» (invites):
// одна и та же ссылка PUBLIC_URL/invite/<token> и привязывает Google, и (у клиента) сама входит в кабинет.
import { nowIso, isoIn, systemClock, tx } from '../db.js';
import { randomToken, sha256hex } from './tokens.js';

/** Срок ссылки для входа. Тексты интерфейса, писем и политики говорят «7 дней». */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function inviteUrl(publicUrl, token) {
  return `${publicUrl}/invite/${token}`;
}

/**
 * Создаёт ссылку (синхронно), удаляя прежние неиспользованные ссылки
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
 * Действующая (не использованная, не просроченная) ссылка по хэшу токена.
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

/**
 * Гасит действующую ссылку (used_at = сейчас) — только если её ещё никто не погасил.
 * Условие «used_at IS NULL» в самом UPDATE: из двух одновременных входов по одной ссылке
 * выигрывает ровно один (второй получает false). Вызывать внутри транзакции вместе с созданием сессии.
 */
export function markInviteUsed(db, tokenHash, clock = systemClock) {
  const now = nowIso(clock);
  const info = db
    .prepare('UPDATE invites SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
    .run(now, tokenHash, now);
  return Number(info.changes) === 1;
}
