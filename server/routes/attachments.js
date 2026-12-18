// Фото чеков (§7): загрузка сырыми байтами JPEG, выдача с проверкой прав, удаление.
import fs from 'node:fs';
import { nowIso, tx } from '../db.js';
import { HttpError, notFoundError, readRawBody, sendBuffer } from '../http.js';
import {
  PHOTO_LIMIT,
  PHOTO_MAX_BYTES,
  attachmentJson,
  attachmentPath,
  parseJpeg,
  removeAttachmentFiles,
  writeAttachmentFile,
} from '../attachments.js';
import { entrySnapshot, photoCount, recordEvent } from '../notify/events.js';
import { touchObject } from './objects.js';

const photoLimitError = () => new HttpError(400, 'photo_limit');

export function registerAttachmentRoutes(route) {
  // Загрузка: тело — сырые байты JPEG ≤ 8 МБ (чтение прерывается сразу за лимитом).
  route(
    'POST',
    /^\/api\/entries\/(\d+)\/attachments$/,
    async ({ app, db, req, params, json }) => {
      const entryId = params[0];
      const entry = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
      if (!entry) throw notFoundError();
      if (photoCount(db, entryId) >= PHOTO_LIMIT) throw photoLimitError();

      const buf = await readRawBody(req, PHOTO_MAX_BYTES, 'photo_too_large');
      const size = parseJpeg(buf);
      if (!buf.length || !size) throw new HttpError(400, 'photo_invalid');

      const fileName = await writeAttachmentFile(app.uploadDir, buf);
      let attachment;
      try {
        attachment = tx(db, () => {
          // Запись могли удалить или дополнить фото, пока читалось тело.
          const current = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
          if (!current) throw notFoundError();
          if (photoCount(db, entryId) >= PHOTO_LIMIT) throw photoLimitError();
          const now = nowIso(app.clock);
          const info = db
            .prepare('INSERT INTO attachments (entry_id, file_name, size, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(entryId, fileName, buf.length, size.width, size.height, now);
          db.prepare('UPDATE entries SET updated_at = ? WHERE id = ?').run(now, entryId);
          touchObject(db, current.object_id, now);
          const updated = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
          recordEvent(db, app.clock, {
            objectId: Number(current.object_id),
            entryId: Number(entryId),
            type: 'photo_added',
            payload: { entry: entrySnapshot(updated, photoCount(db, entryId)), photos: 1 },
          });
          return attachmentJson(db.prepare('SELECT * FROM attachments WHERE id = ?').get(Number(info.lastInsertRowid)));
        });
      } catch (err) {
        await removeAttachmentFiles(app.uploadDir, [fileName], app.logger);
        throw err;
      }
      json(201, { attachment });
    },
    { admin: true, rawBody: true },
  );

  // Выдача: admin — любое фото, client — только фото своего объекта (иначе 404).
  route('GET', /^\/api\/attachments\/(\d+)$/, async ({ app, db, req, res, user, params }) => {
    const row = db
      .prepare(
        `SELECT a.*, o.client_id FROM attachments a
         JOIN entries e ON e.id = a.entry_id
         JOIN objects o ON o.id = e.object_id
         WHERE a.id = ?`,
      )
      .get(params[0]);
    if (!row) throw notFoundError();
    if (user.role !== 'admin' && (row.client_id == null || Number(row.client_id) !== Number(user.id))) throw notFoundError();
    let body;
    try {
      body = await fs.promises.readFile(attachmentPath(app.uploadDir, row.file_name));
    } catch (err) {
      app.logger.error(`[фото] файл ${row.file_name} (#${row.id}) не читается: ${err.code || err.message}`);
      throw notFoundError();
    }
    sendBuffer(req, res, 200, body, {
      'Content-Type': 'image/jpeg',
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, max-age=86400',
    });
  });

  // Удаление фото: событие не создаётся (§8.2), файл — после COMMIT.
  route(
    'DELETE',
    /^\/api\/attachments\/(\d+)$/,
    async ({ app, db, params, noContent }) => {
      const fileName = tx(db, () => {
        const row = db.prepare('SELECT file_name FROM attachments WHERE id = ?').get(params[0]);
        if (!row) throw notFoundError();
        db.prepare('DELETE FROM attachments WHERE id = ?').run(params[0]);
        return row.file_name;
      });
      await removeAttachmentFiles(app.uploadDir, [fileName], app.logger);
      noContent();
    },
    { admin: true },
  );
}
