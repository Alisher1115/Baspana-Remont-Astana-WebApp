// /api/auth/* и /api/invites/:token (§5.3, §5.6, §6).
import { nowIso } from '../db.js';
import { notFoundError, sendError } from '../http.js';
import * as v from '../validate.js';
import { getUserById, notifyAddress, userJson } from '../auth/users.js';
import { findActiveInvite } from '../auth/invites.js';
import { clearSessionCookie, createSession, deleteRequestSession } from '../auth/sessions.js';
import { devLoginAllowed } from '../auth/dev.js';

/**
 * User текущего пользователя. У клиента дополнительно notifyEmail — куда реально уходят письма
 * (users.email или почта последнего входа, как у воркера §8.2), для строки в «Настройках».
 * senderEmail — адрес, с которого приходят письма (только при отправке через SMTP, иначе поля нет):
 * клиенту — для подсказки в «Настройках», владельцу — для текста приглашения в WhatsApp.
 */
async function meJson(app, db, row) {
  const user = userJson(row);
  if (user.role === 'client') user.notifyEmail = notifyAddress(db, row);
  const senderEmail = await app.senderEmail();
  if (senderEmail) user.senderEmail = senderEmail;
  return user;
}

export function registerAuthRoutes(route) {
  route(
    'GET',
    /^\/api\/auth\/providers$/,
    ({ app, req, json }) => {
      json(200, { providers: app.oauth.enabledProviders(), devLogin: devLoginAllowed(app.devLogin, req) });
    },
    { public: true },
  );

  route('GET', /^\/api\/auth\/me$/, async ({ app, db, user, json }) => {
    json(200, { user: await meJson(app, db, user) });
  });

  // Профиль: язык (оба), письма о записях (только клиент; у admin поле игнорируется).
  route('PATCH', /^\/api\/auth\/me$/, async ({ app, db, user, body, json }) => {
    const sets = [];
    const values = [];
    if (v.has(body, 'lang')) { sets.push('lang = ?'); values.push(v.lang(body.lang)); }
    if (user.role === 'client' && v.has(body, 'notify')) { sets.push('notify = ?'); values.push(v.notify(body.notify) ? 1 : 0); }
    if (sets.length) {
      sets.push('updated_at = ?');
      values.push(nowIso(app.clock));
      db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values, Number(user.id));
    }
    json(200, { user: await meJson(app, db, getUserById(db, Number(user.id))) });
  });

  route('POST', /^\/api\/auth\/logout$/, ({ db, app, req, noContent }) => {
    deleteRequestSession(db, req);
    noContent({ 'Set-Cookie': [clearSessionCookie(app.secure)] });
  });

  route(
    'GET',
    /^\/api\/auth\/dev-users$/,
    ({ db, app, req, json }) => {
      if (!devLoginAllowed(app.devLogin, req)) throw notFoundError();
      const users = db
        .prepare("SELECT id, name, role FROM users ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, name, id")
        .all()
        .map((u) => ({ id: Number(u.id), name: u.name, role: u.role }));
      json(200, { users });
    },
    { public: true },
  );

  route(
    'POST',
    /^\/api\/auth\/dev-login$/,
    async ({ db, app, req, body, json }) => {
      if (!devLoginAllowed(app.devLogin, req)) throw notFoundError();
      const userId = body.userId;
      const user = Number.isSafeInteger(userId) && userId > 0 ? getUserById(db, userId) : null;
      if (!user) throw Object.assign(notFoundError(), { field: 'userId' });
      deleteRequestSession(db, req);
      const cookie = createSession(db, Number(user.id), app.secure, app.clock);
      json(200, { user: await meJson(app, db, user) }, { 'Set-Cookie': [cookie] });
    },
    { public: true },
  );

  route(
    'GET',
    /^\/api\/invites\/([^/]+)$/,
    async ({ app, db, req, res, params, json }) => {
      let token;
      try {
        token = decodeURIComponent(params[0]);
      } catch {
        token = '';
      }
      const invite = findActiveInvite(db, token, app.clock);
      if (!invite) {
        sendError(req, res, 404, 'invite_invalid', { extra: { valid: false } });
        return;
      }
      // Адрес отправителя писем (только при SMTP): приглашённый видит, с какого адреса придут уведомления.
      // Только клиенту с включёнными письмами — владельцу и клиенту без писем их не обещаем (как воркер §8.2).
      const getsLetters = invite.user_role === 'client' && Number(invite.user_notify) === 1;
      const senderEmail = getsLetters ? await app.senderEmail() : null;
      json(200, { valid: true, name: invite.user_name, ...(senderEmail ? { senderEmail } : {}) });
    },
    { public: true, rawParams: true },
  );
}
