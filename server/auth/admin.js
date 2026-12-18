// Владелец кабинета (§5.5): создание/обновление и первичная настройка из ADMIN_EMAIL.
import { nowIso, systemClock, tx } from '../db.js';
import { HttpError } from '../http.js';
import * as v from '../validate.js';
import { assertUnique, createUser, findUserByEmail, getUserById, userJson } from './users.js';
import { createInvite } from './invites.js';

export const DEFAULT_ADMIN_NAME = 'Азина';

/**
 * Создаёт владельца или делает владельцем существующего пользователя с этой почтой.
 * Всегда выдаёт новую ссылку-приглашение (на случай, если аккаунт Google владельца — на другой почте).
 * → { user, invite: { token, url, expiresAt }, created }
 */
export function upsertAdmin(db, publicUrl, { email, name } = {}, clock = systemClock) {
  const cleanEmail = v.email(email);
  if (!cleanEmail) throw new HttpError(400, 'email_invalid', { field: 'email', message: 'Укажите почту владельца' });
  const cleanName = name != null && String(name).trim() ? v.name(name) : null;

  return tx(db, () => {
    const existing = findUserByEmail(db, cleanEmail);
    let user;
    let created = false;
    if (existing) {
      const id = Number(existing.id);
      assertUnique(db, { email: cleanEmail }, id);
      db.prepare("UPDATE users SET role = 'admin', name = ?, updated_at = ? WHERE id = ?")
        .run(cleanName || existing.name, nowIso(clock), id);
      user = userJson(getUserById(db, id));
    } else {
      user = createUser(db, { role: 'admin', name: cleanName || DEFAULT_ADMIN_NAME, email: cleanEmail }, clock);
      created = true;
    }
    const invite = createInvite(db, publicUrl, user.id, clock);
    return { user, invite, created };
  });
}

export function hasAdmin(db) {
  return Boolean(db.prepare("SELECT 1 AS x FROM users WHERE role = 'admin' LIMIT 1").get());
}

/** При старте: если владельца ещё нет и задан ADMIN_EMAIL — создать его и напечатать ссылку. */
export function bootstrapAdmin(db, publicUrl, { email, name }, logger = console, clock = systemClock) {
  if (!email || hasAdmin(db)) return null;
  const result = upsertAdmin(db, publicUrl, { email, name }, clock);
  logger.log(
    `Создан владелец кабинета: ${result.user.name} <${result.user.email}>.\n` +
      `Ссылка для первого входа (действует 14 дней, одноразовая):\n  ${result.invite.url}`,
  );
  return result;
}
