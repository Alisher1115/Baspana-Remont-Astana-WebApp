// Очередь уведомлений клиенту (§8.2): события пишутся в той же транзакции, что и изменение.
import { nowIso } from '../db.js';

export const EVENT_TYPES = ['entry_created', 'entry_updated', 'entry_deleted', 'photo_added'];

/** Число фото у записи. */
export function photoCount(db, entryId) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE entry_id = ?').get(entryId).n) || 0;
}

/** Снимок записи для письма: { kind, amount, date, description, photos }. */
export function entrySnapshot(row, photos = 0) {
  return {
    kind: row.kind,
    amount: Number(row.amount),
    date: row.entry_date,
    description: row.description,
    photos: Number(photos) || 0,
  };
}

/**
 * Записывает событие, только если у объекта есть клиент. Вызывать внутри транзакции изменения.
 * payload: { entry, before?, photos? }. → true, если событие записано.
 */
export function recordEvent(db, clock, { objectId, entryId, type, payload }) {
  if (!EVENT_TYPES.includes(type)) throw new Error(`Неизвестный тип события: ${type}`);
  const object = db
    .prepare(
      `SELECT o.client_id FROM objects o JOIN users u ON u.id = o.client_id
       WHERE o.id = ? AND u.role = 'client'`,
    )
    .get(objectId);
  if (!object || object.client_id == null) return false;
  db.prepare(
    `INSERT INTO notification_events (client_id, object_id, entry_id, type, payload, status, attempts, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`,
  ).run(Number(object.client_id), objectId, entryId, type, JSON.stringify(payload), nowIso(clock));
  return true;
}
