// Объекты и записи «Доход»/«Расход» (§6), отметки «Новое» (§8.1), события для писем (§8.2).
import { nowIso, tx } from '../db.js';
import { notFoundError } from '../http.js';
import * as v from '../validate.js';
import { attachmentJson, attachmentsByEntry, fileNamesForEntry, fileNamesForObject, removeAttachmentFiles } from '../attachments.js';
import { entrySnapshot, photoCount, recordEvent } from '../notify/events.js';

// viewer_id — пользователь, для которого считается unseenCount.
const SUMMARY_SELECT = `
  SELECT o.id, o.title, o.address, o.status, o.client_id, u.name AS client_name,
         o.created_at, o.updated_at,
         COALESCE(SUM(CASE WHEN e.kind = 'income'  THEN e.amount END), 0) AS income,
         COALESCE(SUM(CASE WHEN e.kind = 'expense' THEN e.amount END), 0) AS expense,
         COUNT(e.id) AS entries_count,
         MAX(e.entry_date) AS last_entry_date,
         COUNT(CASE WHEN e.id IS NOT NULL AND (ov.seen_at IS NULL OR e.updated_at > ov.seen_at) THEN 1 END) AS unseen_count
  FROM objects o
  LEFT JOIN users u ON u.id = o.client_id
  LEFT JOIN object_views ov ON ov.object_id = o.id AND ov.user_id = :viewer
  LEFT JOIN entries e ON e.object_id = o.id`;

const SUMMARY_ORDER = `
  ORDER BY CASE o.status WHEN 'active' THEN 0 ELSE 1 END,
           COALESCE(MAX(e.entry_date), substr(o.created_at, 1, 10)) DESC,
           o.id DESC`;

function totalsJson(income, expense) {
  const inc = Number(income) || 0;
  const exp = Number(expense) || 0;
  return { income: inc, expense: exp, balance: inc - exp };
}

/** ObjectSummary. unseenCount — только для клиента, у admin всегда 0. */
export function objectJson(row, viewerIsClient = false) {
  return {
    id: Number(row.id),
    title: row.title,
    address: row.address,
    status: row.status,
    client: row.client_id != null ? { id: Number(row.client_id), name: row.client_name } : null,
    totals: totalsJson(row.income, row.expense),
    entriesCount: Number(row.entries_count) || 0,
    lastEntryDate: row.last_entry_date ?? null,
    unseenCount: viewerIsClient ? Number(row.unseen_count) || 0 : 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Entry (с attachments). */
export function entryJson(row, attachmentRows = []) {
  return {
    id: Number(row.id),
    objectId: Number(row.object_id),
    kind: row.kind,
    amount: Number(row.amount),
    date: row.entry_date,
    description: row.description,
    attachments: attachmentRows.map(attachmentJson),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Записи объекта по date убыв., затем id убыв., с фото. */
export function loadEntries(db, objectId) {
  const rows = db.prepare('SELECT * FROM entries WHERE object_id = ? ORDER BY entry_date DESC, id DESC').all(objectId);
  const photos = attachmentsByEntry(db, rows.map((r) => Number(r.id)));
  return rows.map((r) => ({ row: r, photos: photos.get(Number(r.id)) || [] }));
}

function loadEntryJson(db, entryId) {
  const row = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
  if (!row) return null;
  const photos = db.prepare('SELECT * FROM attachments WHERE entry_id = ? ORDER BY id').all(entryId);
  return entryJson(row, photos);
}

/** Сводка объекта для пользователя (строка users) или null. */
export function getObjectSummary(db, id, viewer = null) {
  const row = db.prepare(`${SUMMARY_SELECT} WHERE o.id = :id GROUP BY o.id`).get({ viewer: viewer ? Number(viewer.id) : 0, id: Number(id) });
  return row ? objectJson(row, Boolean(viewer && viewer.role === 'client')) : null;
}

/** Объект, доступный пользователю: admin — любой, client — только свой; иначе 404. */
export function requireObjectFor(db, user, id) {
  const object = getObjectSummary(db, id, user);
  if (!object) throw notFoundError();
  if (user.role !== 'admin' && (!object.client || object.client.id !== Number(user.id))) throw notFoundError();
  return object;
}

export function getTotals(db, objectId) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'income'  THEN amount END), 0) AS income,
              COALESCE(SUM(CASE WHEN kind = 'expense' THEN amount END), 0) AS expense
       FROM entries WHERE object_id = ?`,
    )
    .get(objectId);
  return totalsJson(row.income, row.expense);
}

/** clientId: null или id существующего пользователя с ролью client. */
function checkClientId(db, value) {
  const id = v.clientIdShape(value);
  if (id === null) return null;
  const row = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'client'").get(id);
  if (!row) throw v.invalid('client_invalid', 'clientId');
  return id;
}

export function touchObject(db, objectId, now) {
  db.prepare('UPDATE objects SET updated_at = ? WHERE id = ?').run(now, objectId);
}

export function registerObjectRoutes(route) {
  // Список: admin — все, client — только свои.
  route('GET', /^\/api\/objects$/, ({ db, user, json }) => {
    const isAdmin = user.role === 'admin';
    const sql = `${SUMMARY_SELECT} ${isAdmin ? '' : 'WHERE o.client_id = :viewer'} GROUP BY o.id ${SUMMARY_ORDER}`;
    const rows = db.prepare(sql).all({ viewer: Number(user.id) });
    json(200, { objects: rows.map((r) => objectJson(r, !isAdmin)) });
  });

  route(
    'POST',
    /^\/api\/objects$/,
    ({ app, db, user, body, json }) => {
      const data = {
        title: v.title(body.title),
        address: v.address(body.address),
        clientId: v.has(body, 'clientId') ? checkClientId(db, body.clientId) : null,
        status: v.has(body, 'status') ? v.status(body.status) : 'active',
      };
      const now = nowIso(app.clock);
      const info = db
        .prepare('INSERT INTO objects (title, address, client_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(data.title, data.address, data.clientId, data.status, now, now);
      json(201, { object: getObjectSummary(db, Number(info.lastInsertRowid), user) });
    },
    { admin: true },
  );

  // Объект с записями: admin — любой, client — только свой (чужой → 404).
  // seenAt — прошлый просмотр этим пользователем; после ответа фиксируется текущий.
  route('GET', /^\/api\/objects\/(\d+)$/, ({ app, db, user, params, json }) => {
    const object = requireObjectFor(db, user, params[0]);
    const entries = loadEntries(db, object.id).map(({ row, photos }) => entryJson(row, photos));
    const view = db.prepare('SELECT seen_at FROM object_views WHERE user_id = ? AND object_id = ?').get(Number(user.id), object.id);
    const seenAt = view ? view.seen_at : null;
    json(200, { object, entries, seenAt });
    db.prepare(
      `INSERT INTO object_views (user_id, object_id, seen_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id, object_id) DO UPDATE SET seen_at = excluded.seen_at`,
    ).run(Number(user.id), object.id, nowIso(app.clock));
  });

  route(
    'PATCH',
    /^\/api\/objects\/(\d+)$/,
    ({ app, db, user, body, params, json }) => {
      const id = params[0];
      if (!db.prepare('SELECT id FROM objects WHERE id = ?').get(id)) throw notFoundError();
      const sets = [];
      const values = [];
      if (v.has(body, 'title')) { sets.push('title = ?'); values.push(v.title(body.title)); }
      if (v.has(body, 'address')) { sets.push('address = ?'); values.push(v.address(body.address)); }
      if (v.has(body, 'clientId')) { sets.push('client_id = ?'); values.push(checkClientId(db, body.clientId)); }
      if (v.has(body, 'status')) { sets.push('status = ?'); values.push(v.status(body.status)); }
      if (sets.length) {
        sets.push('updated_at = ?');
        values.push(nowIso(app.clock));
        db.prepare(`UPDATE objects SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
      }
      json(200, { object: getObjectSummary(db, id, user) });
    },
    { admin: true },
  );

  // Удаление объекта: записи, фото, просмотры и события — каскадом; файлы фото — после COMMIT.
  route(
    'DELETE',
    /^\/api\/objects\/(\d+)$/,
    async ({ app, db, params, noContent }) => {
      const files = tx(db, () => {
        const names = fileNamesForObject(db, params[0]);
        const info = db.prepare('DELETE FROM objects WHERE id = ?').run(params[0]);
        if (!info.changes) throw notFoundError();
        return names;
      });
      await removeAttachmentFiles(app.uploadDir, files, app.logger);
      noContent();
    },
    { admin: true },
  );

  // Записи
  route(
    'POST',
    /^\/api\/objects\/(\d+)\/entries$/,
    ({ app, db, user, body, params, json }) => {
      const objectId = params[0];
      if (!db.prepare('SELECT id FROM objects WHERE id = ?').get(objectId)) throw notFoundError();
      const data = {
        kind: v.kind(body.kind),
        amount: v.amount(body.amount),
        date: v.date(body.date),
        description: v.description(body.description),
      };
      const result = tx(db, () => {
        const now = nowIso(app.clock);
        const info = db
          .prepare(
            `INSERT INTO entries (object_id, kind, amount, entry_date, description, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(objectId, data.kind, data.amount, data.date, data.description, Number(user.id), now, now);
        const entryId = Number(info.lastInsertRowid);
        touchObject(db, objectId, now);
        const row = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
        recordEvent(db, app.clock, { objectId, entryId, type: 'entry_created', payload: { entry: entrySnapshot(row, 0) } });
        return { entry: entryJson(row, []), totals: getTotals(db, objectId) };
      });
      json(201, result);
    },
    { admin: true },
  );

  route(
    'PATCH',
    /^\/api\/entries\/(\d+)$/,
    ({ app, db, body, params, json }) => {
      const id = params[0];
      const existing = db.prepare('SELECT * FROM entries WHERE id = ?').get(id);
      if (!existing) throw notFoundError();
      const next = {
        kind: v.has(body, 'kind') ? v.kind(body.kind) : existing.kind,
        amount: v.has(body, 'amount') ? v.amount(body.amount) : Number(existing.amount),
        entry_date: v.has(body, 'date') ? v.date(body.date) : existing.entry_date,
        description: v.has(body, 'description') ? v.description(body.description) : existing.description,
      };
      const changed =
        next.kind !== existing.kind ||
        next.amount !== Number(existing.amount) ||
        next.entry_date !== existing.entry_date ||
        next.description !== existing.description;
      const result = tx(db, () => {
        if (changed) {
          const now = nowIso(app.clock);
          db.prepare('UPDATE entries SET kind = ?, amount = ?, entry_date = ?, description = ?, updated_at = ? WHERE id = ?')
            .run(next.kind, next.amount, next.entry_date, next.description, now, id);
          touchObject(db, existing.object_id, now);
          const photos = photoCount(db, id);
          const row = db.prepare('SELECT * FROM entries WHERE id = ?').get(id);
          recordEvent(db, app.clock, {
            objectId: Number(existing.object_id),
            entryId: Number(id),
            type: 'entry_updated',
            payload: { before: entrySnapshot(existing, photos), entry: entrySnapshot(row, photos) },
          });
        }
        return { entry: loadEntryJson(db, id), totals: getTotals(db, existing.object_id) };
      });
      json(200, result);
    },
    { admin: true },
  );

  // Удаление записи: фото удаляются каскадом, файлы — после COMMIT.
  route(
    'DELETE',
    /^\/api\/entries\/(\d+)$/,
    async ({ app, db, params, json }) => {
      const id = params[0];
      const existing = db.prepare('SELECT * FROM entries WHERE id = ?').get(id);
      if (!existing) throw notFoundError();
      const objectId = Number(existing.object_id);
      const { totals, files } = tx(db, () => {
        const names = fileNamesForEntry(db, id);
        recordEvent(db, app.clock, {
          objectId,
          entryId: Number(id),
          type: 'entry_deleted',
          payload: { entry: entrySnapshot(existing, names.length) },
        });
        db.prepare('DELETE FROM entries WHERE id = ?').run(id);
        touchObject(db, objectId, nowIso(app.clock));
        return { totals: getTotals(db, objectId), files: names };
      });
      await removeAttachmentFiles(app.uploadDir, files, app.logger);
      json(200, { totals });
    },
    { admin: true },
  );
}
