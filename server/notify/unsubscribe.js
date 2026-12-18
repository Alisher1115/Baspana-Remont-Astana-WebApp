// Отписка от писем (§8.2): GET /notify/off?t= — страница с кнопкой (ничего не меняет),
// POST /notify/off — notify = 0 (форма со скрытым полем t или RFC 8058 One-Click с t в адресе).
import crypto from 'node:crypto';
import { nowIso } from '../db.js';
import { notFoundError, readFormBody, sendError, sendHtml } from '../http.js';
import { sha256hex } from '../auth/tokens.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
const SECRET_KEY = 'unsubscribe_secret';

/** Секрет экземпляра для ссылок отписки: создаётся один раз (32 случайных байта) и хранится в app_meta. */
function unsubscribeSecret(db) {
  const select = db.prepare('SELECT value FROM app_meta WHERE key = ?');
  let row = select.get(SECRET_KEY);
  if (!row) {
    db.prepare('INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)').run(SECRET_KEY, crypto.randomBytes(32).toString('base64url'));
    row = select.get(SECRET_KEY);
  }
  return row.value;
}

/**
 * Токен ссылки отписки клиента — постоянный: HMAC-SHA256(секрет, «unsub:<id>») в base64url.
 * Во всех письмах клиента одна и та же ссылка, поэтому List-Unsubscribe и ссылка в подвале
 * старых писем продолжают работать (RFC 8058). В users.notify_token_hash хранится только sha256 токена.
 */
export function unsubscribeToken(db, userId) {
  return crypto.createHmac('sha256', unsubscribeSecret(db)).update(`unsub:${Number(userId)}`).digest('base64url');
}

/** Записывает sha256 токена в users.notify_token_hash, если его там ещё нет (§8.2). */
export function ensureUnsubscribeHash(db, userId, token) {
  const hash = sha256hex(token);
  db.prepare(
    'UPDATE users SET notify_token_hash = ? WHERE id = ? AND (notify_token_hash IS NULL OR notify_token_hash <> ?)',
  ).run(hash, Number(userId), hash);
}

function findUserByToken(db, token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  return db.prepare("SELECT * FROM users WHERE notify_token_hash = ? AND role = 'client'").get(sha256hex(token)) || null;
}

/** Язык страницы для неизвестного токена — по Accept-Language. */
function guessLang(req) {
  const al = String(req.headers['accept-language'] || '').trim().toLowerCase();
  return al.startsWith('kk') ? 'kk' : 'ru';
}

/**
 * ctx: { db, clock, publicUrl, loadPage: () => Promise<{ renderUnsubscribePage }> }
 * Возвращает обработчик (req, res, pathname, query) для путей /notify/*.
 */
export function createUnsubscribeHandler({ db, clock, publicUrl, loadPage }) {
  async function page(req, res, status, lang, state, token) {
    const { renderUnsubscribePage } = await loadPage();
    const html = renderUnsubscribePage({ lang, state, token: state === 'confirm' ? token : undefined, publicUrl });
    sendHtml(req, res, status, html);
  }

  return async function handleNotify(req, res, pathname, query) {
    if (pathname !== '/notify/off') throw notFoundError();
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (isRead) {
      const token = query.get('t') || '';
      const user = findUserByToken(db, token);
      if (!user) {
        await page(req, res, 400, guessLang(req), 'invalid');
        return;
      }
      await page(req, res, 200, user.lang === 'kk' ? 'kk' : 'ru', 'confirm', token);
      return;
    }
    if (req.method !== 'POST') {
      sendError(req, res, 404, 'not_found', { headers: { Allow: 'GET, HEAD, POST' } });
      return;
    }
    const form = await readFormBody(req);
    const token = form.get('t') || query.get('t') || '';
    const user = findUserByToken(db, token);
    if (!user) {
      await page(req, res, 400, guessLang(req), 'invalid');
      return;
    }
    db.prepare('UPDATE users SET notify = 0, updated_at = ? WHERE id = ?').run(nowIso(clock), user.id);
    await page(req, res, 200, user.lang === 'kk' ? 'kk' : 'ru', 'done');
  };
}
