// Общие помощники для тестов (node:test). Не содержит тестов и не имеет побочных эффектов при импорте.
// Контракт: docs/SPEC.md (v2) — §5–§11. Тесты пишутся по спецификации, а не по коду сервера.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const SERVER_DIR = path.join(ROOT, 'server');
export const LOGO_PDF_PATH = path.join(SERVER_DIR, 'assets', 'logo-pdf.jpg');
const APP_URL = pathToFileURL(path.join(SERVER_DIR, 'app.js')).href;

// §5.4 — точное значение заголовка
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; " +
  "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

// §6 — все коды ошибок
export const ERROR_CODES = [
  'unauthorized',
  'forbidden',
  'csrf',
  'not_found',
  'bad_json',
  'too_large',
  'too_many',
  'title_invalid',
  'address_invalid',
  'client_invalid',
  'status_invalid',
  'kind_invalid',
  'amount_invalid',
  'date_invalid',
  'description_invalid',
  'name_invalid',
  'email_invalid',
  'phone_invalid',
  'lang_invalid',
  'notify_invalid',
  'email_taken',
  'photo_invalid',
  'photo_too_large',
  'photo_limit',
  'invite_invalid',
  'pdf_font_missing',
  'internal',
];

// §6 — код ошибки валидации по имени поля запроса
export const VALIDATION_CODE = {
  title: 'title_invalid',
  address: 'address_invalid',
  clientId: 'client_invalid',
  status: 'status_invalid',
  kind: 'kind_invalid',
  amount: 'amount_invalid',
  date: 'date_invalid',
  description: 'description_invalid',
  name: 'name_invalid',
  email: 'email_invalid',
  phone: 'phone_invalid',
  lang: 'lang_invalid',
  notify: 'notify_invalid',
};

export const PHOTO_MAX_BYTES = 8 * 1024 * 1024; // §7: ≤ 8 МБ

export const sha256hex = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const sha256b64url = (s) => crypto.createHash('sha256').update(s).digest('base64url');
export const b64url = (s) => Buffer.from(s).toString('base64url');
export const isIso = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s)) && /^\d{4}-\d{2}-\d{2}T/.test(s);

/** Нормализует пробелы и минус в суммах (§3: U+00A0, U+202F, U+2212) для сравнения текста. */
export const normSpaces = (s) => String(s).replace(/[\u00A0\u202F]/g, ' ').replace(/\u2212/g, '-');

/** Заголовок ответа без учёта регистра: fetch Headers, объект node:http или простой объект. */
export function header(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  const lower = name.toLowerCase();
  for (const k of Object.keys(headers)) if (k.toLowerCase() === lower) return headers[k];
  return undefined;
}

// ---------------------------------------------------------------------------
// Запуск приложения
// ---------------------------------------------------------------------------

export async function loadCreateApp() {
  const mod = await import(APP_URL);
  assert.equal(typeof mod.createApp, 'function', 'server/app.js должен экспортировать createApp');
  return mod.createApp;
}

function rmrf(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  } catch {
    /* временная папка — не критично */
  }
}

/**
 * Создаёт приложение (БД ':memory:', свежие временные uploadDir/outboxDir), слушает порт 0 на 127.0.0.1.
 * base = http://localhost:<port> — fetch шлёт Host: localhost:<port>.
 */
export async function start(options = {}) {
  const createApp = await loadCreateApp();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'baspana-test-'));
  const uploadDir = options.uploadDir ?? path.join(tmp, 'uploads');
  const outboxDir = options.outboxDir ?? path.join(tmp, 'outbox');
  fs.mkdirSync(uploadDir, { recursive: true });
  fs.mkdirSync(outboxDir, { recursive: true });
  let app;
  try {
    app = createApp({ dbPath: ':memory:', ...options, uploadDir, outboxDir });
  } catch (err) {
    rmrf(tmp);
    throw err;
  }
  const { server } = app;
  assert.ok(server instanceof http.Server, 'createApp().server должен быть http.Server');
  assert.equal(server.listening, false, 'createApp() не должен сам слушать порт');
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address();
  const base = `http://localhost:${port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await app.close();
    rmrf(tmp);
  };
  return {
    app,
    db: app.db,
    base,
    port,
    uploadDir,
    outboxDir,
    close,
    /** JSON-запрос к API (см. apiRequest). */
    api: (method, p, body, opts) => apiRequest(base, method, p, body, opts),
    /** Сырой запрос через node:http (произвольный Host, сырые пути). */
    raw: (opts) => rawRequest({ port, ...opts }),
    /** fetch без автоматических редиректов. */
    get: (p, init = {}) => fetch(base + p, { redirect: 'manual', ...init }),
  };
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export function getSetCookies(res) {
  if (res && res.headers && typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const h = res && res.headers && res.headers['set-cookie'];
  if (!h) return [];
  return Array.isArray(h) ? h : [h];
}

export function parseSetCookie(line) {
  const parts = line.split(';').map((s) => s.trim());
  const [nv, ...rest] = parts;
  const eq = nv.indexOf('=');
  const name = nv.slice(0, eq).trim();
  const value = nv.slice(eq + 1).trim();
  const attrs = {};
  for (const a of rest) {
    if (!a) continue;
    const i = a.indexOf('=');
    if (i === -1) attrs[a.toLowerCase()] = true;
    else attrs[a.slice(0, i).trim().toLowerCase()] = a.slice(i + 1).trim();
  }
  return { name, value, attrs, line };
}

/** Последний Set-Cookie с этим именем (или undefined). */
export function findCookie(res, name) {
  const all = getSetCookies(res).map(parseSetCookie).filter((c) => c.name === name);
  return all[all.length - 1];
}

export function isClearingCookie(c) {
  if (!c) return false;
  if (c.attrs['max-age'] !== undefined && Number(c.attrs['max-age']) <= 0) return true;
  if (c.attrs.expires && Date.parse(c.attrs.expires) < Date.now()) return true;
  return false;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/**
 * JSON-запрос. По умолчанию шлёт X-Requested-With: fetch и (если есть тело) Content-Type: application/json.
 * opts.cookie — строка Cookie; opts.headers — доп. заголовки (значение null убирает заголовок);
 * opts.rawBody — тело как есть (строка/Buffer) вместо JSON.stringify(body).
 */
export async function apiRequest(base, method, p, body, opts = {}) {
  const { cookie, headers = {}, rawBody } = opts;
  const h = { 'X-Requested-With': 'fetch' };
  let payload;
  if (rawBody !== undefined) payload = rawBody;
  else if (body !== undefined) payload = JSON.stringify(body);
  if (payload !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  Object.assign(h, headers);
  for (const k of Object.keys(h)) if (h[k] === null || h[k] === undefined) delete h[k];
  const res = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual' });
  const buffer = Buffer.from(await res.arrayBuffer());
  const text = buffer.toString('utf8');
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, body: json, text, buffer, res };
}

function collect(res, resolve) {
  const chunks = [];
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    const buffer = Buffer.concat(chunks);
    const text = buffer.toString('utf8');
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    resolve({ status: res.statusCode, headers: res.headers, buffer, text, body: json, res });
  };
  res.on('data', (c) => chunks.push(c));
  res.on('end', finish);
  res.on('aborted', finish);
  res.on('close', finish);
  res.on('error', finish);
}

/** Запрос через node:http: позволяет задать Host и отправить путь без нормализации. */
export function rawRequest({ port, method = 'GET', path: p, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => collect(res, resolve));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/**
 * Отправляет тело кусками и перестаёт писать, как только пришёл ответ (сервер вправе прервать
 * чтение тела — §7 «чтение тела прерывается»). Большое тело (> 1 МБ) — с Expect: 100-continue:
 * сервер, отклоняющий запрос по Content-Length, успевает ответить до того, как пошли байты тела
 * (иначе на Windows RST от сервера может «съесть» уже пришедший ответ). Ошибки сокета после ответа игнорируются.
 */
export function sendBytes({ port, method = 'POST', path: p, headers = {}, body = Buffer.alloc(0), chunkSize = 256 * 1024 }) {
  return new Promise((resolve, reject) => {
    let gotResponse = false;
    let settled = false;
    const expectContinue = body.length > 1024 * 1024;
    const h = { 'Content-Length': String(body.length), ...(expectContinue ? { Expect: '100-continue' } : {}), ...headers };
    for (const k of Object.keys(h)) if (h[k] === null || h[k] === undefined) delete h[k];
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h, agent: false });
    req.on('response', (res) => {
      gotResponse = true;
      collect(res, (out) => {
        settled = true;
        resolve(out);
        setImmediate(() => req.destroy());
      });
    });
    req.on('error', (err) => {
      if (gotResponse || settled) return;
      settled = true;
      reject(new Error(`соединение оборвано до ответа сервера: ${err.code || err.message}`));
    });
    let off = 0;
    const pump = () => {
      while (off < body.length) {
        if (gotResponse || req.destroyed) return;
        const chunk = body.subarray(off, off + chunkSize);
        off += chunk.length;
        if (!req.write(chunk)) {
          req.once('drain', pump);
          return;
        }
      }
      if (!gotResponse && !req.destroyed) req.end();
    };
    if (expectContinue) {
      req.flushHeaders();
      let started = false;
      // RFC 9110 §10.1.1: если 100 Continue так и не пришёл, клиент вправе отправить тело сам
      const fallback = setTimeout(() => go(), 1000);
      const go = () => {
        if (started) return;
        started = true;
        clearTimeout(fallback);
        setImmediate(pump);
      };
      req.once('continue', go);
      req.once('response', () => clearTimeout(fallback));
    } else pump();
  });
}

/** Загрузка фото чека (§7): сырые байты, Content-Type image/jpeg, X-Requested-With: fetch. */
export function uploadPhoto(ctx, entryId, bytes, { cookie, headers = {} } = {}) {
  const h = { 'Content-Type': 'image/jpeg', 'X-Requested-With': 'fetch', ...headers };
  if (cookie) h.Cookie = cookie;
  return sendBytes({ port: ctx.port, path: `/api/entries/${entryId}/attachments`, headers: h, body: bytes });
}

/** Разбирает Location ответа относительно base. */
export function locationOf(res, base = 'http://app.invalid') {
  const loc = header(res.headers, 'location');
  assert.ok(loc, `ожидался заголовок Location (статус ${res.status ?? res.statusCode})`);
  return new URL(loc, base);
}

/** Проверяет редирект на /login?error=<code>. */
export function assertLoginError(res, code, base) {
  const status = res.status ?? res.statusCode;
  assert.ok([302, 303].includes(status), `ожидался редирект, получен ${status}`);
  const u = locationOf(res, base);
  assert.equal(u.pathname, '/login', `ожидался редирект на /login, получен ${u.href}`);
  assert.equal(u.searchParams.get('error'), code, `ожидался error=${code}, получен ${u.href}`);
  return u;
}

/** Ошибка API по §6: статус, JSON { code, error, field? }. */
export function assertError(r, status, code, field) {
  const where = `${r.status} ${String(r.text ?? '').slice(0, 300)}`;
  assert.equal(r.status, status, `ожидался ${status} ${code}, получен ${where}`);
  assert.match(String(header(r.headers, 'content-type') || ''), /^application\/json/, `ошибка должна быть JSON: ${where}`);
  assert.ok(r.body && typeof r.body === 'object', `тело ошибки — JSON-объект: ${where}`);
  assert.equal(r.body.code, code, `code: ${where}`);
  assert.equal(typeof r.body.error, 'string', `error — строка: ${where}`);
  assert.ok(r.body.error.length > 0, `error не пустой: ${where}`);
  if (field !== undefined) assert.equal(r.body.field, field, `field: ${where}`);
}

/** Ошибка валидации: 400, code по §6, field = имя поля. */
export function assertValidation(r, field, code = VALIDATION_CODE[field]) {
  assertError(r, 400, code, field);
}

/** Заголовки безопасности §5.4 — на всех ответах. */
export function assertSecurityHeaders(headers, what = '') {
  assert.equal(header(headers, 'content-security-policy'), CSP, `CSP ${what}`);
  assert.equal(header(headers, 'x-content-type-options'), 'nosniff', `nosniff ${what}`);
  assert.equal(header(headers, 'referrer-policy'), 'same-origin', `Referrer-Policy ${what}`);
  assert.equal(header(headers, 'x-frame-options'), 'DENY', `X-Frame-Options ${what}`);
}

/** Ждёт, пока условие станет истинным (без фиксированных пауз: проверяет сразу и затем часто). */
export async function eventually(check, message = 'условие не выполнилось', timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) assert.fail(message);
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ---------------------------------------------------------------------------
// Пользователи, объекты, записи
// ---------------------------------------------------------------------------

/** Вход через dev-login (нужен devLogin:true и Host localhost). Возвращает строку Cookie "sid=…". */
export async function devLogin(ctx, userId) {
  const r = await ctx.api('POST', '/api/auth/dev-login', { userId });
  assert.equal(r.status, 200, `dev-login: ожидался 200, получен ${r.status} ${r.text}`);
  const c = findCookie(r.res, 'sid');
  assert.ok(c && c.value, 'dev-login должен ставить cookie sid');
  return `sid=${c.value}`;
}

/** Типовой набор: admin + два клиента, сессии для всех. */
export async function seedUsers(ctx) {
  const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
  const c1 = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@example.com', phone: '+7 701 000 00 01' });
  const c2 = ctx.app.createUser({ role: 'client', name: 'Бекзат', email: 'bekzat@example.com' });
  const adminCookie = await devLogin(ctx, admin.id);
  const c1Cookie = await devLogin(ctx, c1.id);
  const c2Cookie = await devLogin(ctx, c2.id);
  return { admin, c1, c2, adminCookie, c1Cookie, c2Cookie };
}

/** Создать объект от имени admin и вернуть его ObjectSummary. */
export async function createObject(ctx, cookie, body) {
  const r = await ctx.api('POST', '/api/objects', body, { cookie });
  assert.equal(r.status, 201, `создание объекта: ${r.status} ${r.text}`);
  return r.body.object;
}

/** Добавить запись и вернуть {entry, totals}. */
export async function addEntry(ctx, cookie, objectId, body) {
  const r = await ctx.api('POST', `/api/objects/${objectId}/entries`, body, { cookie });
  assert.equal(r.status, 201, `создание записи: ${r.status} ${r.text}`);
  return r.body;
}

// ---------------------------------------------------------------------------
// Фото (JPEG), шрифты для PDF
// ---------------------------------------------------------------------------

let logoBytes;
/** Байты server/assets/logo-pdf.jpg — валидный JPEG 707×158. */
export function logoJpeg() {
  logoBytes ??= fs.readFileSync(LOGO_PDF_PATH);
  return logoBytes;
}

/**
 * Тот же JPEG, но с уникальным COM-сегментом (FF FE) после APP0 — другие байты, те же размеры.
 * Нужен, чтобы фото не совпадали между собой и с логотипом.
 */
export function jpegVariant(tag) {
  const src = logoJpeg();
  let at = 2;
  if (src[2] === 0xff && src[3] >= 0xe0 && src[3] <= 0xef) at = 4 + src.readUInt16BE(4);
  const data = Buffer.from(`baspana-test:${tag}`, 'latin1');
  const seg = Buffer.alloc(4 + data.length);
  seg[0] = 0xff;
  seg[1] = 0xfe;
  seg.writeUInt16BE(2 + data.length, 2);
  data.copy(seg, 4);
  return Buffer.concat([src.subarray(0, at), seg, src.subarray(at)]);
}

// §9: порядок автопоиска шрифтов
export const PDF_FONT_CANDIDATES = [
  ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
  ['/usr/share/fonts/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf'],
  ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/arialbd.ttf'],
  ['/Library/Fonts/Arial.ttf', '/Library/Fonts/Arial Bold.ttf'],
  ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'],
];

/** Первый существующий шрифт из списка §9: { regular, bold } или null. */
export function findPdfFonts() {
  for (const [regular, bold] of PDF_FONT_CANDIDATES) {
    if (fs.existsSync(regular)) return { regular, bold: fs.existsSync(bold) ? bold : regular };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Часы и почта для уведомлений (§8, §11: options.now, options.mailer)
// ---------------------------------------------------------------------------

/** Управляемые часы. Старт — текущее время, округлённое до минуты (чтобы сессии не «протухали»). */
export function fakeClock(startMs = Math.floor(Date.now() / 60_000) * 60_000) {
  let t = startMs;
  return {
    now: () => new Date(t),
    advance(minutes) {
      t += minutes * 60_000;
      return t;
    },
    get ms() {
      return t;
    },
    iso() {
      return new Date(t).toISOString();
    },
  };
}

/** Подменный mailer: send({to, subject, text, html, headers}). fail — ошибка, которую бросать. */
export function fakeMailer() {
  const m = {
    sent: [],
    calls: 0,
    fail: null,
    async send(msg) {
      m.calls += 1;
      if (m.fail) throw m.fail;
      m.sent.push(msg);
    },
  };
  return m;
}

// ---------------------------------------------------------------------------
// Мок OAuth-провайдера
// ---------------------------------------------------------------------------

/**
 * HTTP-сервер на 127.0.0.1:0. Маршруты задаются mock.on(path, (req) => ({status, json} | {status, raw})).
 * Все запросы пишутся в mock.requests: {method, path, query, headers, bodyText, form}.
 */
export async function startMockProvider() {
  const handlers = new Map();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://mock.invalid');
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const record = {
        method: req.method,
        path: url.pathname,
        query: url.searchParams,
        headers: req.headers,
        bodyText,
        form: new URLSearchParams(bodyText),
      };
      requests.push(record);
      const handler = handlers.get(url.pathname);
      const out = handler ? await handler(record) : { status: 404, json: { error: 'not_found' } };
      res.writeHead(out.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(out.raw ?? JSON.stringify(out.json ?? {}));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err && err.message) }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    requests,
    urls(prefix) {
      return { authorizeUrl: `${base}/${prefix}/authorize`, tokenUrl: `${base}/${prefix}/token` };
    },
    on(p, fn) {
      handlers.set(p, fn);
    },
    reset() {
      handlers.clear();
      requests.length = 0;
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

/** id_token без настоящей подписи: base64url(header).base64url(payload).x (§5.2 — подпись не проверяется). */
export function makeIdToken(payload, hdr = { alg: 'RS256', kid: 'test-kid', typ: 'JWT' }) {
  return `${b64url(JSON.stringify(hdr))}.${b64url(JSON.stringify(payload))}.x`;
}

export const nowSec = () => Math.floor(Date.now() / 1000);

/** GET /auth/:provider/start. Возвращает state/nonce из Location и cookie oflow. */
export async function oauthStart(ctx, provider, query = {}, headers = {}) {
  const qs = new URLSearchParams(query).toString();
  const res = await fetch(`${ctx.base}/auth/${provider}/start${qs ? `?${qs}` : ''}`, { redirect: 'manual', headers });
  await res.arrayBuffer();
  const loc = res.headers.get('location');
  const authUrl = loc ? new URL(loc, ctx.base) : null;
  const oflow = findCookie(res, 'oflow');
  return {
    res,
    status: res.status,
    authUrl,
    state: authUrl ? authUrl.searchParams.get('state') : null,
    nonce: authUrl ? authUrl.searchParams.get('nonce') : null,
    oflow,
    cookie: oflow ? `oflow=${oflow.value}` : '',
  };
}

/** GET-callback: Google возвращает пользователя обычным переходом с query. */
export async function oauthCallback(ctx, provider, params, cookie, headers = {}) {
  const qs = new URLSearchParams(params).toString();
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  const res = await fetch(`${ctx.base}/auth/${provider}/callback?${qs}`, { redirect: 'manual', headers: h });
  await res.arrayBuffer();
  return res;
}

/** Cookie sid из ответа callback'а как строка "sid=…" (или null). */
export function sidFrom(res) {
  const c = findCookie(res, 'sid');
  return c && c.value && !isClearingCookie(c) ? `sid=${c.value}` : null;
}
