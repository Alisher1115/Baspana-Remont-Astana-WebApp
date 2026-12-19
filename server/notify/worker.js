// Рассылка сводок клиенту (§8.2): один проход воркера — runNotifications().
//
// Ошибки отправки (поля temporary/scope у SmtpError и MailError, см. server/mail/smtp.js):
// - global (соединение, TLS, вход, отправитель, лимит отправки ящика, 421, папка outbox): дело не в письме —
//   проход прерывается, рассылка ставится на паузу, attempts событий не растут, письма ждут в очереди.
//   Временный сбой (сеть, 4xx) — пауза 1, 2, 4 … 30 минут; ошибка настройки (неверный пароль, сертификат,
//   MAIL_FROM) — 60 минут, чтобы не долбить сервер неверным паролем (Gmail за это блокирует вход).
//   В журнал — первая ошибка и дальше не чаще раза в час (или когда сменилась причина); восстановление — тоже.
//   Защита от «вечной пробки»: если письмо одного и того же клиента останавливало рассылку
//   STUCK_CLIENT_PAUSES раз подряд, в следующих проходах оно идёт последним; если другим клиентам в этом
//   проходе письма ушли, а ему снова «общая» ошибка — она считается временной ошибкой этого письма (ниже).
// - message, временная (4xx на RCPT/DATA): attempts + 1, повтор этому клиенту не раньше чем через
//   5 мин, 30 мин, 2 ч, 6 ч; после MAX_ATTEMPTS неудач — failed.
// - message, постоянная (5xx на RCPT/DATA, неверный адрес получателя): повтор бесполезен — сразу failed.
// - прочие ошибки (без этих полей): attempts + 1 и повтор на следующем проходе; после MAX_ATTEMPTS — failed.
// Паузы и сроки повтора — в памяти: после перезапуска (например, с исправленным паролем) пробуем сразу.
import { nowIso, tx } from '../db.js';
import { notifyAddress } from '../auth/users.js';
import { collapseEvents } from './collapse.js';
import { ensureUnsubscribeHash, unsubscribeToken } from './unsubscribe.js';

export const MAX_ATTEMPTS = 5;
export const WORKER_INTERVAL_MS = 60 * 1000;
const MINUTE = 60 * 1000;
/** Пауза перед повтором письма клиенту после 1-й, 2-й, 3-й, 4-й временной неудачи (4xx на RCPT/DATA). */
export const RETRY_DELAYS_MS = [5 * MINUTE, 30 * MINUTE, 120 * MINUTE, 360 * MINUTE];
/** Пауза всей рассылки: временный сбой — от 1 до 30 минут (вдвое каждый раз), ошибка настройки — 60 минут. */
export const OUTAGE_PAUSE_MIN_MS = MINUTE;
export const OUTAGE_PAUSE_MAX_MS = 30 * MINUTE;
export const CONFIG_PAUSE_MS = 60 * MINUTE;
/** Одинаковую ошибку паузы пишем в журнал не чаще раза в час. */
const PAUSE_LOG_EVERY_MS = 60 * MINUTE;
/** Столько пауз подряд из-за письма одного клиента — и его письмо идёт в проходе последним. */
export const STUCK_CLIENT_PAUSES = 3;

const STOP = Symbol('stop');

/** Вид ошибки отправки: 'outage' | 'config' (вся рассылка), 'deferred' | 'rejected' (это письмо), 'unknown'. */
export function classifyMailError(err) {
  if (!err || typeof err !== 'object') return 'unknown';
  if (err.scope === 'global') return err.temporary === false ? 'config' : 'outage';
  if (err.scope === 'message') return err.temporary === false ? 'rejected' : 'deferred';
  return 'unknown';
}

function reasonOf(err) {
  return err && err.message ? err.message : String(err);
}

function logInfo(logger, ...args) {
  const fn = logger.info || logger.log;
  if (typeof fn === 'function') fn.apply(logger, args);
}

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

/** Получатель с именем клиента: «"Айгерим" <a@b.kz>» (имя в кавычках; mailer закодирует его по RFC 2047). */
function toLine(name, email) {
  // eslint-disable-next-line no-control-regex
  const n = String(name ?? '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
  return n ? `"${n.replace(/[\\"]/g, (c) => `\\${c}`)}" <${email}>` : String(email);
}

/**
 * opts: {
 *   db, clock, logger, publicUrl,
 *   delayMinutes, maxDelayMinutes,
 *   getMailer: () => Promise<{ send, senderEmail? }>,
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
  /** clientId → время (мс), раньше которого письмо этому клиенту не повторяем. */
  const retryAt = new Map();
  /** Пауза всей рассылки после ошибки соединения/входа/настройки. */
  const pause = { until: 0, failures: 0, loggedAt: 0, loggedReason: '' };
  /** Клиент, на письме которого рассылка вставала на паузу, и сколько раз подряд. */
  const stuck = { clientId: null, count: 0 };
  let warned = false;

  function unstick(clientId) {
    if (stuck.clientId !== clientId) return;
    stuck.clientId = null;
    stuck.count = 0;
  }

  function pauseAll(kind, err, now) {
    pause.failures += 1;
    const wait =
      kind === 'config'
        ? CONFIG_PAUSE_MS
        : Math.min(OUTAGE_PAUSE_MAX_MS, OUTAGE_PAUSE_MIN_MS * 2 ** Math.min(pause.failures - 1, 20));
    pause.until = now + wait;
    const reason = reasonOf(err);
    if (pause.failures === 1 || reason !== pause.loggedReason || now - pause.loggedAt >= PAUSE_LOG_EVERY_MS) {
      pause.loggedAt = now;
      pause.loggedReason = reason;
      const minutes = Math.round(wait / MINUTE);
      const tail = `Письма ждут в очереди, следующая попытка через ${minutes} мин.`;
      if (kind === 'config') logger.error(`[уведомления] письма не отправляются — проверьте настройки почты: ${reason}. ${tail}`);
      else if (err && err.smtpCode) logger.warn(`[уведомления] почтовый сервер временно не принимает письма: ${reason}. ${tail}`);
      else logger.warn(`[уведомления] почтовый сервер недоступен: ${reason}. ${tail}`);
    }
  }

  function resumeAll() {
    if (!pause.failures) return;
    logInfo(logger, `[уведомления] почта снова работает (после ${pause.failures} неудачных попыток), очередь отправляется`);
    pause.until = 0;
    pause.failures = 0;
    pause.loggedAt = 0;
    pause.loggedReason = '';
  }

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
    const lang = user.lang === 'kk' ? 'kk' : 'ru';
    try {
      const { renderDigestEmail } = await loadDigest();
      const mailer = await getMailer();
      // Подсказка «добавьте в контакты» внизу письма — с тем же адресом, что в From.
      const mail = renderDigestEmail({
        lang,
        clientName: user.name,
        objects,
        publicUrl,
        unsubscribeUrl: offUrl,
        senderEmail: mailer.senderEmail,
      });
      if (!warned && Array.isArray(mailer.warnings)) {
        warned = true;
        for (const w of mailer.warnings) logger.warn(`[уведомления] ${w}`);
      }
      await mailer.send({
        to: toLine(user.name, address),
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        headers: {
          // RFC 8058: почтовая программа отписывает одной кнопкой — POST на этот адрес (§8.2)
          'List-Unsubscribe': `<${offUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          // RFC 3834: письмо автоматическое — автоответчики («в отпуске») на него не отвечают
          'Auto-Submitted': 'auto-generated',
          'X-Auto-Response-Suppress': 'OOF, AutoReply',
          'Content-Language': lang,
        },
      });
    } catch (err) {
      if (isClosed()) return undefined;
      return handleFailure(clientId, ownIds, err, result);
    }
    if (isClosed()) return undefined;
    const sentAt = nowIso(clock);
    setStatus(ownIds, 'sent', sentAt);
    retryAt.delete(clientId);
    unstick(clientId);
    resumeAll();
    result.sent += 1;
    return undefined;
  }

  /** Ошибка отправки письма клиенту → пауза рассылки (STOP), отложенный повтор или failed. */
  function handleFailure(clientId, ownIds, err, result) {
    let kind = classifyMailError(err);
    const now = clock().getTime();
    const reason = reasonOf(err);
    if (kind === 'outage' || kind === 'config') {
      // Из-за этого письма рассылка уже вставала STUCK_CLIENT_PAUSES раз подряд, а в этом проходе другим
      // клиентам письма ушли — почта работает, не проходит именно это письмо: считаем его временной ошибкой
      // письма (попытка +1, повтор по RETRY_DELAYS_MS, после MAX_ATTEMPTS — failed), очередь не стоит.
      if (result.sent > 0 && stuck.clientId === clientId && stuck.count >= STUCK_CLIENT_PAUSES) {
        kind = 'deferred';
      } else {
        stuck.count = stuck.clientId === clientId ? stuck.count + 1 : 1;
        stuck.clientId = clientId;
        pauseAll(kind, err, now);
        return STOP;
      }
    }
    unstick(clientId);
    // Сервер ответил отказом именно этому письму — значит, почта в целом работает.
    if (kind === 'deferred' || kind === 'rejected') resumeAll();
    const marks = ownIds.map(() => '?').join(',');
    const { failed, attempts } = tx(db, () => {
      db.prepare(`UPDATE notification_events SET attempts = attempts + 1 WHERE id IN (${marks}) AND status = 'pending'`).run(
        ...ownIds,
      );
      const info = db
        .prepare(
          `UPDATE notification_events SET status = 'failed'
           WHERE id IN (${marks}) AND status = 'pending' AND (attempts >= ? OR ?)`,
        )
        .run(...ownIds, MAX_ATTEMPTS, kind === 'rejected' ? 1 : 0);
      const row = db.prepare(`SELECT MAX(attempts) AS n FROM notification_events WHERE id IN (${marks})`).get(...ownIds);
      return { failed: Number(info.changes) > 0, attempts: Number(row && row.n) || 0 };
    });
    if (failed) {
      retryAt.delete(clientId);
      result.failed += 1;
      if (kind === 'rejected') logger.error(`[уведомления] сервер отказал в письме клиенту #${clientId}, повторять не будем: ${reason}`);
      else logger.error(`[уведомления] письмо клиенту #${clientId} не отправлено после ${MAX_ATTEMPTS} попыток: ${reason}`);
      return undefined;
    }
    if (kind === 'deferred') {
      const wait = RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1];
      retryAt.set(clientId, now + wait);
      logger.warn(`[уведомления] письмо клиенту #${clientId} отложено сервером, повтор через ${Math.round(wait / MINUTE)} мин: ${reason}`);
    } else {
      logger.warn(`[уведомления] письмо клиенту #${clientId} не отправлено, повторим позже: ${reason}`);
    }
    return undefined;
  }

  async function runOnce() {
    const result = { sent: 0, skipped: 0, failed: 0 };
    if (isClosed()) return result;
    const now = clock().getTime();
    if (pause.until && now < pause.until) return result; // почта недоступна или не настроена — ждём
    const groups = db
      .prepare(
        `SELECT client_id, MIN(created_at) AS first_at, MAX(created_at) AS last_at
         FROM notification_events WHERE status = 'pending' GROUP BY client_id ORDER BY MIN(id)`,
      )
      .all();
    // Письмо одного клиента раз за разом останавливает рассылку — остальные идут вперёд него (handleFailure).
    if (stuck.count >= STUCK_CLIENT_PAUSES) {
      const i = groups.findIndex((g) => Number(g.client_id) === stuck.clientId);
      if (i >= 0) groups.push(...groups.splice(i, 1));
    }
    for (const g of groups) {
      if (isClosed()) break;
      const sinceLast = now - Date.parse(g.last_at);
      const sinceFirst = now - Date.parse(g.first_at);
      if (!(sinceLast >= delayMs || sinceFirst >= maxDelayMs)) continue;
      const clientId = Number(g.client_id);
      if ((retryAt.get(clientId) || 0) > now) continue;
      try {
        if ((await processClient(clientId, result)) === STOP) break;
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
