// Клиенты, их входы, сессии и ссылки для входа (§6). Только для владельца; admin здесь не виден (→ 404).
import { nowIso, tx } from '../db.js';
import { notFoundError } from '../http.js';
import * as v from '../validate.js';
import { assertUnique, createUser, mapUniqueError, notifyAddress } from '../auth/users.js';
import { createInvite } from '../auth/invites.js';
import { deleteUserSessions } from '../auth/sessions.js';

const collator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });
const PROVIDER_NAMES = { google: 'Google' };

/** Identity = { id, provider, label (почта), lastLoginAt } */
function identityJson(row) {
  return {
    id: Number(row.id),
    provider: row.provider,
    label: row.email || PROVIDER_NAMES[row.provider] || row.provider,
    lastLoginAt: row.last_login_at ?? null,
  };
}

/** Client[] (или один клиент, если задан id), по имени. */
function loadClients(db, clock, id = null) {
  const where = id == null ? '' : ' AND u.id = ?';
  const args = id == null ? [] : [id];
  const rows = db
    .prepare(
      `SELECT u.*, (SELECT COUNT(*) FROM objects o WHERE o.client_id = u.id) AS objects_count
       FROM users u WHERE u.role = 'client'${where}`,
    )
    .all(...args);
  if (!rows.length) return [];
  const identities = db
    .prepare(
      `SELECT i.* FROM identities i JOIN users u ON u.id = i.user_id
       WHERE u.role = 'client'${where} ORDER BY i.created_at, i.id`,
    )
    .all(...args);
  const now = nowIso(clock);
  const invites = db
    .prepare(
      `SELECT i.user_id, MAX(i.expires_at) AS expires_at FROM invites i JOIN users u ON u.id = i.user_id
       WHERE u.role = 'client' AND i.used_at IS NULL AND i.expires_at > ?${where} GROUP BY i.user_id`,
    )
    .all(now, ...args);
  // Действующие сессии — на скольких устройствах клиент сейчас вошёл.
  const sessions = db
    .prepare(
      `SELECT s.user_id, COUNT(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE u.role = 'client' AND s.expires_at > ?${where} GROUP BY s.user_id`,
    )
    .all(now, ...args);

  const identitiesByUser = new Map();
  for (const row of identities) {
    const key = Number(row.user_id);
    if (!identitiesByUser.has(key)) identitiesByUser.set(key, []);
    identitiesByUser.get(key).push(identityJson(row));
  }
  const inviteByUser = new Map(invites.map((r) => [Number(r.user_id), r.expires_at]));
  const sessionsByUser = new Map(sessions.map((r) => [Number(r.user_id), Number(r.n)]));

  return rows
    .map((row) => {
      const uid = Number(row.id);
      const expiresAt = inviteByUser.get(uid);
      return {
        id: uid,
        name: row.name,
        email: row.email ?? null,
        phone: row.phone ?? '',
        lang: row.lang === 'kk' ? 'kk' : 'ru',
        notify: Number(row.notify) === 1,
        notifyEmail: notifyAddress(db, row),
        objectsCount: Number(row.objects_count) || 0,
        identities: identitiesByUser.get(uid) || [],
        invite: expiresAt ? { expiresAt } : null,
        lastLogin: row.last_login_at ? { at: row.last_login_at, method: row.last_login_method === 'link' ? 'link' : 'google' } : null,
        activeSessions: sessionsByUser.get(uid) || 0,
        createdAt: row.created_at,
      };
    })
    .sort((a, b) => collator.compare(a.name, b.name) || a.id - b.id);
}

function getClient(db, clock, id) {
  return loadClients(db, clock, id)[0] || null;
}

function requireClient(db, id) {
  const row = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'client'").get(id);
  if (!row) throw notFoundError();
  return Number(row.id);
}

export function registerClientRoutes(route) {
  route('GET', /^\/api\/clients$/, ({ app, db, json }) => {
    json(200, { clients: loadClients(db, app.clock) });
  }, { admin: true });

  route(
    'POST',
    /^\/api\/clients$/,
    ({ db, app, body, json }) => {
      const { user, invite } = tx(db, () => {
        const created = createUser(
          db,
          {
            role: 'client',
            name: body.name,
            email: body.email,
            phone: body.phone,
            lang: body.lang,
            notify: body.notify,
          },
          app.clock,
        );
        return { user: created, invite: createInvite(db, app.publicUrl, created.id, app.clock) };
      });
      json(201, { client: getClient(db, app.clock, user.id), invite: { url: invite.url, expiresAt: invite.expiresAt } });
    },
    { admin: true },
  );

  route(
    'PATCH',
    /^\/api\/clients\/(\d+)$/,
    ({ app, db, body, params, json }) => {
      const id = requireClient(db, params[0]);
      const sets = [];
      const values = [];
      let email;
      if (v.has(body, 'name')) { sets.push('name = ?'); values.push(v.name(body.name)); }
      if (v.has(body, 'email')) { email = v.email(body.email); sets.push('email = ?'); values.push(email); }
      if (v.has(body, 'phone')) { sets.push('phone = ?'); values.push(v.phone(body.phone)); }
      if (v.has(body, 'lang')) { sets.push('lang = ?'); values.push(v.lang(body.lang)); }
      if (v.has(body, 'notify')) { sets.push('notify = ?'); values.push(v.notify(body.notify) ? 1 : 0); }
      if (sets.length) {
        assertUnique(db, { email }, id);
        sets.push('updated_at = ?');
        values.push(nowIso(app.clock));
        try {
          db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
        } catch (err) {
          throw mapUniqueError(err);
        }
      }
      json(200, { client: getClient(db, app.clock, id) });
    },
    { admin: true },
  );

  // Объекты клиента остаются (client_id → NULL); личности, приглашения, сессии,
  // просмотры и события удаляются каскадом.
  route(
    'DELETE',
    /^\/api\/clients\/(\d+)$/,
    ({ db, params, noContent }) => {
      const id = requireClient(db, params[0]);
      tx(db, () => {
        db.prepare("DELETE FROM users WHERE id = ? AND role = 'client'").run(id);
      });
      noContent();
    },
    { admin: true },
  );

  route(
    'POST',
    /^\/api\/clients\/(\d+)\/invite$/,
    ({ db, app, params, json }) => {
      const id = requireClient(db, params[0]);
      const invite = createInvite(db, app.publicUrl, id, app.clock);
      json(201, { invite: { url: invite.url, expiresAt: invite.expiresAt } });
    },
    { admin: true },
  );

  // «Выйти на всех устройствах»: удаляются все сессии клиента (только его). Личности и ссылки остаются.
  route(
    'DELETE',
    /^\/api\/clients\/(\d+)\/sessions$/,
    ({ db, params, noContent }) => {
      const id = requireClient(db, params[0]);
      deleteUserSessions(db, id);
      noContent();
    },
    { admin: true },
  );

  // Отвязка входа. Если почта в карточке совпадает с почтой этого входа, она тоже убирается:
  // иначе при следующем входе тот же аккаунт Google снова привязался бы по почте (§5.1 п. 5.3)
  // и «Отвязать» ничего бы не закрыло.
  route(
    'DELETE',
    /^\/api\/clients\/(\d+)\/identities\/(\d+)$/,
    ({ app, db, params, noContent }) => {
      const id = requireClient(db, params[0]);
      tx(db, () => {
        const identity = db.prepare('SELECT id, email FROM identities WHERE id = ? AND user_id = ?').get(params[1], id);
        if (!identity) throw notFoundError();
        db.prepare('DELETE FROM identities WHERE id = ?').run(identity.id);
        const user = db.prepare('SELECT email FROM users WHERE id = ?').get(id);
        if (identity.email && user.email && String(user.email).toLowerCase() === String(identity.email).toLowerCase()) {
          db.prepare('UPDATE users SET email = NULL, updated_at = ? WHERE id = ?').run(nowIso(app.clock), id);
        }
        deleteUserSessions(db, id);
      });
      noContent();
    },
    { admin: true },
  );
}
