// Общие помощники HTTP: ошибки с кодами (§6), JSON-ответы, редиректы, cookie, тело запроса, заголовки (§5.4).

export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; " +
  "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

export const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
};

export const JSON_LIMIT = 64 * 1024;
export const FORM_LIMIT = 16 * 1024;
// Сверх этого объёма JSON/форму даже не дочитываем — рвём соединение.
const HARD_LIMIT = 1024 * 1024;

/**
 * Запасные тексты ошибок на русском (§6). Интерфейс переводит ошибку по code,
 * а error показывает, только если перевода нет.
 */
export const ERROR_TEXT = {
  unauthorized: 'Войдите в систему',
  forbidden: 'Недостаточно прав',
  csrf: 'Запрос отклонён',
  not_found: 'Не найдено',
  bad_json: 'Некорректный запрос',
  too_large: 'Слишком большой запрос',
  too_many: 'Слишком много попыток. Подождите 15 минут.',
  title_invalid: 'Укажите название объекта — до 120 символов',
  address_invalid: 'Адрес — не больше 200 символов',
  client_invalid: 'Выберите клиента из списка',
  status_invalid: 'Выберите статус: в работе или завершён',
  kind_invalid: 'Выберите: доход или расход',
  amount_invalid: 'Укажите сумму целым числом тенге',
  date_invalid: 'Укажите правильную дату',
  description_invalid: 'Заполните описание — до 300 символов',
  name_invalid: 'Укажите имя — до 100 символов',
  email_invalid: 'Проверьте почту — например, name@gmail.com',
  phone_invalid: 'Телефон — не больше 30 символов',
  lang_invalid: 'Выберите язык: русский или казахский',
  notify_invalid: 'Укажите, отправлять ли письма',
  email_taken: 'Эта почта уже есть у другого пользователя',
  photo_invalid: 'Не удалось прочитать фото. Нужен файл JPG.',
  photo_too_large: 'Фото больше 8 МБ',
  photo_limit: 'У записи уже 10 фото — больше добавить нельзя',
  invite_invalid: 'Ссылка-приглашение недействительна или устарела',
  pdf_font_missing: 'Не найден шрифт для PDF. Укажите PDF_FONT_REGULAR на сервере.',
  internal: 'Внутренняя ошибка сервера',
};

/**
 * Ошибка, которую обработчик превращает в ответ { code, error, field? }.
 * opts: { field, message (переопределяет запасной текст) }
 */
export class HttpError extends Error {
  constructor(status, code, opts = {}) {
    super(opts.message || ERROR_TEXT[code] || ERROR_TEXT.internal);
    this.status = status;
    this.code = code;
    if (opts.field) this.field = opts.field;
  }
}

export const notFoundError = () => new HttpError(404, 'not_found');

export function setSecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

function finish(req, res, status, body, headers) {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  if (body == null) {
    if (status !== 204 && status !== 304) res.setHeader('Content-Length', '0');
    res.writeHead(status);
    res.end();
    return;
  }
  res.setHeader('Content-Length', String(body.length));
  res.writeHead(status);
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

export function sendJson(req, res, status, data, headers = {}) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  finish(req, res, status, body, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
}

/**
 * «Мягкое» закрытие соединения, пока тело запроса ещё идёт. Если клиент прислал
 * Connection: close, Node после ответа вызывает socket.destroySoon() и закрывает сокет
 * с непрочитанными байтами — это TCP RST, и клиент теряет уже отправленный ответ.
 * Для этого сокета destroySoon заменяется: ответ дописывается и отправляется FIN,
 * а сокет закрывается, когда тело дочитано (лимиты discardBody обрывают раньше).
 */
function lingerOnClose(req) {
  const socket = req.socket;
  if (!socket || socket.destroyed || Object.hasOwn(socket, 'destroySoon')) return;
  socket.destroySoon = function lingeringDestroySoon() {
    delete socket.destroySoon;
    if (socket.writable) socket.end();
    const destroyWhenFlushed = () => {
      if (socket.destroyed) return;
      if (socket.writableFinished) socket.destroy();
      else socket.once('finish', () => socket.destroy());
    };
    if (req.complete) destroyWhenFlushed();
    else req.once('end', destroyWhenFlushed);
  };
  // Тело дочитано раньше, чем понадобилось закрытие, — возвращаем обычное поведение.
  req.once('end', () => {
    if (Object.hasOwn(socket, 'destroySoon')) delete socket.destroySoon;
  });
}

/** Ответ-ошибка { code, error, field? } (+ extra-поля, например valid:false). */
export function sendError(req, res, status, code, { field, message, extra, headers } = {}) {
  const data = { ...(extra || {}), code, error: message || ERROR_TEXT[code] || ERROR_TEXT.internal };
  if (field) data.field = field;
  sendJson(req, res, status, data, headers);
}

/** HttpError → ответ { code, error, field? }. */
export function sendHttpError(req, res, err) {
  sendError(req, res, err.status, err.code, { field: err.field, message: err.message });
}

export const DISCARD_MAX_BYTES = 32 * 1024 * 1024;
export const DISCARD_TIMEOUT_MS = 15 * 1000;

/**
 * Ответ отправлен раньше, чем дочитано тело (лимит фото, ошибка до чтения тела).
 * Тело больше не сохраняется и не обрабатывается; остаток выбрасывается, чтобы клиент
 * спокойно дописал запрос и прочитал ответ (иначе закрытие сокета с непрочитанными данными
 * даёт TCP RST, и fetch видит обрыв вместо 413). Сверх DISCARD_MAX_BYTES или дольше
 * DISCARD_TIMEOUT_MS — соединение обрывается.
 */
export function discardBody(req, { maxBytes = DISCARD_MAX_BYTES, timeoutMs = DISCARD_TIMEOUT_MS } = {}) {
  if (req.complete || req.destroyed || req.discardingBody) return;
  req.discardingBody = true;
  lingerOnClose(req);
  let discarded = 0;
  const drop = () => {
    clearTimeout(timer);
    req.socket?.destroy();
  };
  const timer = setTimeout(drop, timeoutMs);
  timer.unref();
  req.on('data', (chunk) => {
    discarded += chunk.length;
    if (discarded > maxBytes) drop();
  });
  req.once('end', () => clearTimeout(timer));
  req.once('close', () => clearTimeout(timer));
  req.on('error', () => clearTimeout(timer));
  req.resume();
}

export function sendNoContent(req, res, headers = {}) {
  finish(req, res, 204, null, headers);
}

export function sendText(req, res, status, text, headers = {}) {
  finish(req, res, status, Buffer.from(text, 'utf8'), { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
}

export function sendHtml(req, res, status, html, headers = {}) {
  finish(req, res, status, Buffer.from(html, 'utf8'), { 'Content-Type': 'text/html; charset=utf-8', ...headers });
}

export function sendBuffer(req, res, status, buffer, headers = {}) {
  finish(req, res, status, buffer, headers);
}

export function redirect(req, res, location, cookies) {
  appendCookies(res, cookies);
  finish(req, res, 302, null, { Location: location });
}

/** Добавляет Set-Cookie (несколько cookie — массивом). */
export function appendCookies(res, cookies) {
  if (!cookies || !cookies.length) return;
  const prev = res.getHeader('Set-Cookie');
  const list = prev == null ? [] : Array.isArray(prev) ? prev : [String(prev)];
  res.setHeader('Set-Cookie', [...list, ...cookies]);
}

export function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (!name || name in out) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

/** Строка Set-Cookie. opts: { httpOnly, path, maxAge, sameSite, secure } */
export function serializeCookie(name, value, opts = {}) {
  let s = `${name}=${value}`;
  if (opts.httpOnly !== false) s += '; HttpOnly';
  if (opts.sameSite) s += `; SameSite=${opts.sameSite}`;
  s += `; Path=${opts.path || '/'}`;
  if (opts.maxAge != null) s += `; Max-Age=${opts.maxAge}`;
  if (opts.secure) s += '; Secure';
  return s;
}

const abortedError = () => Object.assign(new Error('request aborted'), { aborted: true });

/**
 * Читает тело запроса целиком. Превышение limit → HttpError 413 too_large
 * (тело до HARD_LIMIT дочитывается и выбрасывается, чтобы клиент получил ответ).
 */
export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > HARD_LIMIT) {
        fail(new HttpError(413, 'too_large'));
        req.destroy();
        return;
      }
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (tooLarge) reject(new HttpError(413, 'too_large'));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', fail);
    req.on('close', () => {
      if (!done) fail(abortedError());
    });
  });
}

/**
 * Потоковое чтение «сырого» тела (фото чеков, §7) с жёстким лимитом: как только
 * прочитано больше limit байт (или Content-Length больше limit), приём тела прерывается
 * (уже прочитанное выбрасывается, остаток — discardBody) и бросается HttpError(413, code).
 */
export function readRawBody(req, limit, code) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      discardBody(req);
      reject(new HttpError(413, code));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
    };
    const settle = (fn, value) => {
      if (done) return;
      done = true;
      cleanup();
      fn(value);
    };
    function onData(chunk) {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        settle(reject, new HttpError(413, code));
        discardBody(req);
        return;
      }
      chunks.push(chunk);
    }
    function onEnd() {
      settle(resolve, Buffer.concat(chunks, size));
    }
    function onError(err) {
      settle(reject, err);
    }
    function onClose() {
      settle(reject, abortedError());
    }
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('close', onClose);
  });
}

/** Тело API: только JSON-объект, ≤ 64 КБ. Пустое тело → {}. */
export async function readJsonBody(req) {
  const buf = await readBody(req, JSON_LIMIT);
  if (buf.length === 0) return {};
  let data;
  try {
    data = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad_json');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, 'bad_json');
  }
  return data;
}

/** Тело формы (POST /notify/off — отписка): urlencoded, ≤ 16 КБ. */
export async function readFormBody(req) {
  const buf = await readBody(req, FORM_LIMIT);
  return new URLSearchParams(buf.toString('utf8'));
}

/** IP клиента; при trustProxy — правое значение X-Forwarded-For (его дописал наш прокси). */
export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff.join(',') : xff;
    if (typeof raw === 'string' && raw.trim()) {
      const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
      if (parts.length) return parts[parts.length - 1];
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

/** Имя хоста из заголовка Host без порта, в нижнем регистре; IPv6 — в скобках. */
export function hostName(req) {
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? host : host.slice(0, end + 1);
  }
  const colon = host.indexOf(':');
  return colon === -1 ? host : host.slice(0, colon);
}

/** Совпадает ли host из Origin с заголовком Host. */
export function originMatchesHost(req) {
  const origin = req.headers.origin;
  if (origin == null) return true;
  const host = String(req.headers.host || '').trim();
  if (!host) return false;
  try {
    const o = new URL(String(origin));
    if (o.protocol !== 'http:' && o.protocol !== 'https:') return false;
    // Разбираем Host по той же схеме, чтобы порт по умолчанию нормализовался одинаково.
    const h = new URL(`${o.protocol}//${host}`);
    return o.host === h.host;
  } catch {
    return false;
  }
}

/**
 * Content-Disposition с ASCII-именем и filename* (RFC 6266 / RFC 5987) для имени на языке отчёта.
 */
export function contentDisposition(type, asciiName, utf8Name) {
  const safeAscii = String(asciiName).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  let value = `${type}; filename="${safeAscii}"`;
  if (utf8Name) value += `; filename*=UTF-8''${encodeRfc5987(utf8Name)}`;
  return value;
}

function encodeRfc5987(s) {
  return encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}
