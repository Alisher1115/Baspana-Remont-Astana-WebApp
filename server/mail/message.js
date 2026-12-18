// Сборка письма RFC 5322 / MIME: заголовки в RFC 2047 (UTF-8 base64), тела base64 UTF-8,
// multipart/alternative (текст + HTML). Внедрение CR/LF в заголовки невозможно (§8.2).
import crypto from 'node:crypto';
import { domainToASCII } from 'node:url';

const CRLF = '\r\n';

/** Заголовки, которые собираем сами; через extra headers их подменить нельзя. */
const RESERVED = new Set([
  'from',
  'to',
  'cc',
  'bcc',
  'subject',
  'date',
  'message-id',
  'mime-version',
  'content-type',
  'content-transfer-encoding',
]);

export class MailError extends Error {
  constructor(message, code = 'MAIL_INVALID') {
    super(message);
    this.name = 'MailError';
    this.code = code;
  }
}

// eslint-disable-next-line no-control-regex
const CTL = /[\u0000-\u001f\u007f]/;

/** Свёртка пробельных символов (включая CR/LF) в один пробел — для текстовых заголовков. */
function flatten(s) {
  // eslint-disable-next-line no-control-regex
  return String(s ?? '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
}

/** ASCII-адрес local@domain; домен IDN переводится в punycode. Иначе — MailError. */
export function normalizeEmail(addr) {
  const s = String(addr ?? '').trim();
  if (!s || s.length > 254 || CTL.test(s) || /[\s<>()[\]\\,;:"]/.test(s)) throw new MailError(`некорректный адрес: ${JSON.stringify(s)}`);
  const at = s.lastIndexOf('@');
  if (at < 1 || at === s.length - 1) throw new MailError(`некорректный адрес: ${JSON.stringify(s)}`);
  const local = s.slice(0, at);
  // eslint-disable-next-line no-control-regex
  if (!/^[\x21-\x7e]+$/.test(local) || local.length > 64) throw new MailError('адреса с не-ASCII именем ящика не поддерживаются');
  const domain = domainToASCII(s.slice(at + 1).toLowerCase());
  if (!domain || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(domain)) {
    throw new MailError(`некорректный домен адреса: ${JSON.stringify(s)}`);
  }
  return `${local}@${domain}`;
}

/** 'Имя <a@b.kz>' | 'a@b.kz' | { name, email } → { name, email }. */
export function parseAddress(value) {
  if (value && typeof value === 'object') return { name: flatten(value.name), email: normalizeEmail(value.email) };
  const s = String(value ?? '').trim();
  const m = /^([\s\S]*?)\s*<([^<>]+)>$/.exec(s);
  if (m) {
    let name = m[1].trim();
    if (name.startsWith('"') && name.endsWith('"') && name.length >= 2) name = name.slice(1, -1).replace(/\\(.)/g, '$1');
    return { name: flatten(name), email: normalizeEmail(m[2]) };
  }
  return { name: '', email: normalizeEmail(s) };
}

/**
 * RFC 2047: UTF-8 base64 encoded-words, каждое ≤ 75 символов, символы не разрываются.
 * firstOffset — сколько символов строки уже занято («Subject: »), чтобы первая строка была ≤ 78.
 * Возвращает массив слов (их соединяют свёрткой CRLF + пробел).
 */
export function encodeWords(text, firstOffset = 0) {
  const words = [];
  let chunk = '';
  let bytes = 0;
  // строка = отступ + 12 символов обёртки + base64 (4 символа на 3 байта) ≤ 78
  const firstMax = Math.max(3, Math.min(45, Math.floor((66 - firstOffset) / 4) * 3));
  for (const ch of String(text)) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > (words.length ? 45 : firstMax) && chunk) {
      words.push(chunk);
      chunk = '';
      bytes = 0;
    }
    chunk += ch;
    bytes += n;
  }
  if (chunk || !words.length) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`);
}

function needsEncoding(s) {
  // eslint-disable-next-line no-control-regex
  return /[^\x20-\x7e]/.test(s) || /=\?/.test(s);
}

/** Неструктурированный заголовок (Subject): ASCII как есть со свёрткой, иначе encoded-words. */
function unstructured(nameLen, value) {
  const v = flatten(value);
  if (!needsEncoding(v)) return foldAscii(nameLen, v);
  return encodeWords(v, nameLen + 2).join(`${CRLF} `);
}

/** Свёртка ASCII-значения по пробелам, чтобы строки были ≤ 78 символов, где это возможно. */
function foldAscii(nameLen, v) {
  const words = v.split(' ');
  let out = '';
  let lineLen = nameLen + 2;
  for (const w of words) {
    if (!out) {
      out = w;
      lineLen += w.length;
    } else if (lineLen + 1 + w.length > 78) {
      out += `${CRLF} ${w}`;
      lineLen = 1 + w.length;
    } else {
      out += ` ${w}`;
      lineLen += 1 + w.length;
    }
  }
  return out;
}

/** { name, email } → значение заголовка From/To. */
export function formatAddress({ name, email }, firstOffset = 0) {
  if (!name) return email;
  if (needsEncoding(name)) return `${encodeWords(name, firstOffset).join(`${CRLF} `)} <${email}>`;
  // ASCII-имя — quoted-string
  return `"${name.replace(/[\\"]/g, (c) => `\\${c}`)}" <${email}>`;
}

/** Дата RFC 5322: 'Fri, 18 Dec 2026 11:50:00 +0000'. */
export function formatDate(d = new Date()) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${days[d.getUTCDay()]}, ${p(d.getUTCDate())} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`
  );
}

function base64Lines(text) {
  const b64 = Buffer.from(String(text), 'utf8').toString('base64');
  return b64.match(/.{1,76}/g)?.join(CRLF) ?? '';
}

/** Проверка имени и значения дополнительного заголовка; CR/LF/NUL → MailError. */
function extraHeader(name, value) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name)) throw new MailError(`некорректное имя заголовка: ${JSON.stringify(name)}`);
  if (RESERVED.has(name.toLowerCase())) throw new MailError(`заголовок ${name} задаётся автоматически`);
  const v = String(value ?? '');
  if (/[\r\n\0]/.test(v)) throw new MailError(`в заголовке ${name} недопустимы переводы строк`);
  // eslint-disable-next-line no-control-regex
  const clean = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const out = needsEncoding(clean) ? encodeWords(clean).join(`${CRLF} `) : clean;
  const line = `${name}: ${out}`;
  if (line.split(CRLF).some((l) => l.length > 998)) throw new MailError(`заголовок ${name} слишком длинный`);
  return line;
}

/**
 * Собирает письмо. Возвращает { raw (строка с CRLF), messageId, from, to: [email] }.
 * opts: { from, to (строка | массив | {name,email}), subject, text, html?, headers?, date?, messageIdDomain? }
 */
export function buildMessage({ from, to, subject, text, html, headers, date = new Date(), messageIdDomain } = {}) {
  const sender = parseAddress(from);
  const recipients = (Array.isArray(to) ? to : [to]).map(parseAddress);
  if (!recipients.length) throw new MailError('нет получателя');
  if (typeof text !== 'string' && typeof html !== 'string') throw new MailError('пустое письмо');

  const domain = messageIdDomain || sender.email.split('@')[1];
  const messageId = `<${crypto.randomBytes(16).toString('hex')}@${domain}>`;
  const lines = [
    `From: ${formatAddress(sender, 6)}`,
    `To: ${recipients.map((r, i) => formatAddress(r, i ? 1 : 4)).join(`,${CRLF} `)}`,
    `Subject: ${unstructured('Subject'.length, subject ?? '')}`,
    `Date: ${formatDate(date)}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ];
  for (const [name, value] of Object.entries(headers || {})) {
    if (value === undefined || value === null) continue;
    lines.push(extraHeader(name, value));
  }

  const part = (type, body) =>
    [`Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', base64Lines(body)].join(CRLF);

  let body;
  if (typeof text === 'string' && typeof html === 'string') {
    const boundary = `=_alt_${crypto.randomBytes(12).toString('hex')}`;
    lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    body = [
      'This is a multi-part message in MIME format.',
      `--${boundary}`,
      part('text/plain', text),
      `--${boundary}`,
      part('text/html', html),
      `--${boundary}--`,
      '',
    ].join(CRLF);
  } else {
    const isHtml = typeof text !== 'string';
    lines.push(`Content-Type: ${isHtml ? 'text/html' : 'text/plain'}; charset=UTF-8`, 'Content-Transfer-Encoding: base64');
    body = `${base64Lines(isHtml ? html : text)}${CRLF}`;
  }
  const raw = `${lines.join(CRLF)}${CRLF}${CRLF}${body}`;
  return { raw, messageId, from: sender.email, to: recipients.map((r) => r.email) };
}
