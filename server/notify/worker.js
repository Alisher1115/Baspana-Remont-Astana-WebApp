// Рассылка сводок клиенту (§8.2): один проход воркера — runNotifications().
import { nowIso, tx } from '../db.js';
import { notifyAddress } from '../auth/users.js';
import { collapseEvents } from './collapse.js';
import { ensureUnsubscribeHash, unsubscribeToken } from './unsubscribe.js';

export const MAX_ATTEMPTS = 5;
export const WORKER_INTERVAL_MS = 60 * 1000;

/** Итоги объекта: { income, expense, balance } (целые тенге). */
function totalsFor(db, objectId) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'income'  THEN amount END), 0) AS income,
              COALESCE(SUM(CASE WHEN kind = 'expense' THEN amount END), 0) AS expense
       FROM entries WHERE object_id = ?`,
    )
    .get(objectId);
  const income = Number(row.income) || 0;
  const expense = Number(row.expense) || 0;
  return { income, expense, balance: income - expense };
}

export function unsubscribeUrl(publicUrl, token) {
  return `${publicUrl}/notify/off?t=${encodeURIComponent(token)}`;
}

/**
 * opts: {
 *   db, clock, logger, publicUrl,
 *   delayMinutes, maxDelayMinutes,
 *   getMailer: () => Promise<{ send }>,
 *   loadDigest: () => Promise<{ renderDigestEmail }>,
 *   isClosed: () => boolean,
 * }
 * → { run() → Promise<{ sent, skipped, failed }> } — проходы выполняются строго по очереди.
 * Счётчики — по письмам (сводкам клиентам): sent — отправлено, skipped — сводка не нужна
 * (уведомления выключены, нет адреса, нечего писать), failed — события сводки ушли в failed.
 */
export function createNotifier(opts) {
  const { db, clock, logger, publicUrl, getMailer, loadDigest, isClosed } = opts;
  const delayMs = Math.max(0, Number(opts.delayMinutes) || 0) * 60 * 1000;
  const maxDelayMs = Math.max(0, Number(opts.maxDelayMinutes) || 0) * 60 * 1000;
  let queue = Promise.resolve();

  const setStatus = (ids, status, sentAt = null) => {
    if (!ids.length) return;
    const stmt = db.prepare('UPDATE notification_events SET status = ?, sent_at = ? WHERE id = ? AND status = ?');
    tx(db, () => {
      for (const id of ids) stmt.run(status, sentAt, id, 'pending');
    });
  };

  async function processClient(clientId, result) {
    const events = db
      .prepare("SELECT * FROM notification_events WHERE client_id = ? AND status = 'pending' ORDER BY id")
      .all(clientId);
    if (!events.length) return;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(clientId);

    // Объект мог сменить клиента — чужие теперь события не отправляем.
    const ownerOf = new Map();
    const own = [];
    const stale = [];
    for (const e of events) {
      const objectId = e.object_id == null ? null : Number(e.object_id);
      if (objectId != null && !ownerOf.has(objectId)) {
        const row = db.prepare('SELECT client_id FROM objects WHERE id = ?').get(objectId);
        ownerOf.set(objectId, row && row.client_id != null ? Number(row.client_id) : null);
      }
      if (objectId != null && ownerOf.get(objectId) === clientId) own.push(e);
      else stale.push(e);
    }
    setStatus(stale.map((e) => Number(e.id)), 'skipped');
    if (!own.length) return;
    const ownIds = own.map((e) => Number(e.id));

    const address = user && user.role === 'client' && Number(user.notify) === 1 ? notifyAddress(db, user) : null;
    if (!address) {
      setStatus(ownIds, 'skipped');
      result.skipped += 1;
      return;
    }

    const collapsed = collapseEvents(own);
    if (!collapsed.length) {
      setStatus(ownIds, 'skipped');
      result.skipped += 1;
      return;
    }

    const objects = collapsed.map(({ objectId, changes }) => {
      const row = db.prepare('SELECT id, title, address FROM objects WHERE id = ?').get(objectId);
      return { id: Number(row.id), title: row.title, address: row.address, totals: totalsFor(db, objectId), changes };
    });

    // Токен отписки постоянный (HMAC от id клиента): ссылки из всех прошлых писем остаются рабочими.
    // Хэш записывается до отправки, если его ещё нет, — ссылка работает, даже если процесс упадёт сразу после письма.
    const token = unsubscribeToken(db, clientId);
    ensureUnsubscribeHash(db, clientId, token);
    const offUrl = unsubscribeUrl(publicUrl, token);
    try {
      const { renderDigestEmail } = await loadDigest();
      const mail = renderDigestEmail({ lang: user.lang === 'kk' ? 'kk' : 'ru', clientName: user.name, objects, publicUrl, unsubscribeUrl: offUrl });
      const mailer = await getMailer();
      await mailer.send({
        to: address,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        headers: {
          'List-Unsubscribe': `<${offUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      });
    } catch (err) {
      if (isClosed()) return;
      const failed = tx(db, () => {
        db.prepare(
          `UPDATE notification_events SET attempts = attempts + 1
           WHERE id IN (${ownIds.map(() => '?').join(',')}) AND status = 'pending'`,
        ).run(...ownIds);
        const info = db
          .prepare(
            `UPDATE notification_events SET status = 'failed'
             WHERE id IN (${ownIds.map(() => '?').join(',')}) AND status = 'pending' AND attempts >= ?`,
          )
          .run(...ownIds, MAX_ATTEMPTS);
        return Number(info.changes) > 0;
      });
      const reason = err && err.message ? err.message : String(err);
      if (failed) {
        result.failed += 1;
        logger.error(`[уведомления] письмо клиенту #${clientId} не отправлено после ${MAX_ATTEMPTS} попыток: ${reason}`);
      } else {
        logger.warn(`[уведомления] письмо клиенту #${clientId} не отправлено, повторим позже: ${reason}`);
      }
      return;
    }
    if (isClosed()) return;
    const sentAt = nowIso(clock);
    setStatus(ownIds, 'sent', sentAt);
    result.sent += 1;
  }

  async function runOnce() {
    const result = { sent: 0, skipped: 0, failed: 0 };
    if (isClosed()) return result;
    const now = clock().getTime();
    const groups = db
      .prepare(
        `SELECT client_id, MIN(created_at) AS first_at, MAX(created_at) AS last_at
         FROM notification_events WHERE status = 'pending' GROUP BY client_id ORDER BY MIN(id)`,
      )
      .all();
    for (const g of groups) {
      if (isClosed()) break;
      const sinceLast = now - Date.parse(g.last_at);
      const sinceFirst = now - Date.parse(g.first_at);
      if (!(sinceLast >= delayMs || sinceFirst >= maxDelayMs)) continue;
      try {
        await processClient(Number(g.client_id), result);
      } catch (err) {
        if (isClosed()) break;
        logger.error(`[уведомления] ошибка обработки клиента #${g.client_id}:`, err && err.stack ? err.stack : err);
      }
    }
    return result;
  }

  return {
    run() {
      const next = queue.then(runOnce, runOnce);
      queue = next.catch(() => {});
      return next;
    },
  };
}
