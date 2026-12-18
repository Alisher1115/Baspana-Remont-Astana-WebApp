// Загрузка .env и сборка настроек из переменных окружения (§2.1).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Простой парсер .env: KEY=VALUE, строки-комментарии «#», кавычки '…' и "…"
 * (в двойных работают \n и \"), необязательный префикс export. Одно значение — одна строка.
 * Уже заданные переменные окружения не перезаписываются.
 */
export function loadDotEnv(file = path.join(PROJECT_ROOT, '.env')) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    let value = m[2];
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      const rest = value.slice(1);
      const end = findClosingQuote(rest, quote);
      value = end === -1 ? rest : rest.slice(0, end);
      if (quote === '"') {
        value = value.replace(/\\([nrt"\\])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' })[c]);
      }
    } else {
      const hash = value.search(/\s#/);
      if (hash !== -1) value = value.slice(0, hash);
      value = value.trim();
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

function findClosingQuote(s, quote) {
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && quote === '"') {
      i += 1;
      continue;
    }
    if (s[i] === quote) return i;
  }
  return -1;
}

export function envFlag(value) {
  return /^(1|true|yes|on)$/i.test(String(value || '').trim());
}

/** Путь к БД: DB_PATH или ./data/app.db; относительный — от корня проекта. */
export function resolveDbPath(value = process.env.DB_PATH) {
  const p = value && value.trim() ? value.trim() : './data/app.db';
  if (p === ':memory:') return p;
  return path.resolve(PROJECT_ROOT, p);
}

export function resolvePort(value = process.env.PORT) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n < 65536 && String(value || '').trim() !== '' ? n : 3000;
}

/** PUBLIC_URL без «/» в конце; по умолчанию http://localhost:PORT. */
export function resolvePublicUrl(env = process.env) {
  const raw = env.PUBLIC_URL && env.PUBLIC_URL.trim() ? env.PUBLIC_URL.trim() : `http://localhost:${resolvePort(env.PORT)}`;
  return raw.replace(/\/+$/, '');
}

/**
 * Проверка PUBLIC_URL при старте (§2.1): только адрес сайта — http:// или https://, домен (и порт),
 * без пути, «?…», «#…» и логина. Из него строятся redirect_uri для Google, ссылки-приглашения
 * и ссылки в письмах, а по https:// cookie получают Secure. → null, если адрес годится, иначе текст ошибки.
 */
export function checkPublicUrl(publicUrl) {
  const example = 'PUBLIC_URL должен быть вида https://cabinet.example.kz (без / в конце)';
  let u;
  try {
    u = new URL(String(publicUrl));
  } catch {
    return `${example}, а сейчас: ${publicUrl}`;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return `${example}: адрес начинается с https://, а сейчас: ${publicUrl}`;
  if (!u.hostname) return `${example}, а сейчас: ${publicUrl}`;
  if (u.username || u.password) return `${example}: без логина и пароля в адресе`;
  if (u.pathname !== '/' || u.search || u.hash || /[?#]/.test(String(publicUrl))) {
    return `${example}: только адрес сайта, без пути, «?» и «#», а сейчас: ${publicUrl}`;
  }
  return null;
}

/** Настройки входа для createApp: Google включён, только если заданы обе его переменные. */
export function providersFromEnv(env = process.env) {
  const has = (...keys) => keys.every((k) => env[k] && env[k].trim());
  const providers = {};
  if (has('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET')) {
    providers.google = { clientId: env.GOOGLE_CLIENT_ID.trim(), clientSecret: env.GOOGLE_CLIENT_SECRET.trim() };
  }
  return providers;
}

/** Путь к папке: значение переменной (относительное — от корня проекта) или папка рядом с БД. */
function resolveDataDir(value, dbPath, name) {
  const v = value && value.trim();
  if (v) return path.resolve(PROJECT_ROOT, v);
  if (dbPath === ':memory:') return undefined; // createApp сам создаст временную папку
  return path.join(path.dirname(dbPath), name);
}

/** UPLOAD_DIR или <папка DB_PATH>/uploads (§2.1). */
export function resolveUploadDir(env = process.env, dbPath = resolveDbPath(env.DB_PATH)) {
  return resolveDataDir(env.UPLOAD_DIR, dbPath, 'uploads');
}

/** OUTBOX_DIR или <папка DB_PATH>/outbox (§2.1). */
export function resolveOutboxDir(env = process.env, dbPath = resolveDbPath(env.DB_PATH)) {
  return resolveDataDir(env.OUTBOX_DIR, dbPath, 'outbox');
}

/** Неотрицательное число минут или значение по умолчанию. */
export function resolveMinutes(value, fallback) {
  const s = String(value ?? '').trim();
  if (!s) return fallback;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const MAIL_BRAND = 'Baspana Remont Astana';
const BARE_EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/**
 * Настройки SMTP (§8.2) или undefined, если SMTP_HOST не задан (тогда письма — файлами в OUTBOX_DIR).
 * SMTP_SECURE: 1 — TLS сразу (465), 0 — STARTTLS (587); не задан — по порту (465 → TLS).
 * SMTP_PORT не задан: 465, а при SMTP_SECURE=0 — 587 (STARTTLS на 465 не бывает).
 * MAIL_FROM не задан: «Baspana Remont Astana <SMTP_USER>», если SMTP_USER — адрес почты (Gmail и почта
 * хостинга отправляют только от имени своего ящика), иначе noreply@<хост PUBLIC_URL>.
 * MAIL_FROM — голый адрес: имя «Baspana Remont Astana» добавляется. MAIL_REPLY_TO — необязательный Reply-To.
 * SMTP_PASS передаётся как есть (пробелы пароля приложения Google убирает server/mail/smtp.js).
 */
export function smtpFromEnv(env = process.env, publicUrl = resolvePublicUrl(env)) {
  const host = env.SMTP_HOST && env.SMTP_HOST.trim();
  if (!host) return undefined;
  const value = (key) => (env[key] && env[key].trim() ? env[key].trim() : undefined);
  const secureRaw = value('SMTP_SECURE');
  const portRaw = Number(env.SMTP_PORT);
  const portSet = Number.isInteger(portRaw) && portRaw > 0 && portRaw < 65536 && String(env.SMTP_PORT).trim() !== '';
  const port = portSet ? portRaw : secureRaw && !envFlag(secureRaw) ? 587 : 465;
  const secure = secureRaw ? envFlag(secureRaw) : port === 465;
  let domain = 'localhost';
  try {
    domain = new URL(publicUrl).hostname || domain;
  } catch {
    /* неверный PUBLIC_URL: server/index.js не запустит сервер (checkPublicUrl) */
  }
  const user = value('SMTP_USER');
  let from = value('MAIL_FROM');
  if (!from) from = `${MAIL_BRAND} <${user && BARE_EMAIL.test(user) ? user : `noreply@${domain}`}>`;
  else if (BARE_EMAIL.test(from)) from = `${MAIL_BRAND} <${from}>`;
  return {
    host,
    port,
    secure,
    user,
    pass: env.SMTP_PASS ? env.SMTP_PASS : undefined,
    from,
    replyTo: value('MAIL_REPLY_TO'),
  };
}

/**
 * Оператор и почта для страницы /privacy (§2.1, §5.7). Пустые значения → undefined:
 * тогда оператор — «Baspana Remont Astana», а строки с почтой на странице нет.
 */
export function privacyFromEnv(env = process.env) {
  const value = (key) => (env[key] && env[key].trim() ? env[key].trim() : undefined);
  return { operator: value('PRIVACY_OPERATOR'), contactEmail: value('PRIVACY_CONTACT_EMAIL') };
}

/** Шрифты PDF из env или null (тогда автопоиск §9). */
export function pdfFontsFromEnv(env = process.env) {
  const regular = env.PDF_FONT_REGULAR && env.PDF_FONT_REGULAR.trim();
  if (!regular) return null;
  const bold = env.PDF_FONT_BOLD && env.PDF_FONT_BOLD.trim();
  return { regular: path.resolve(PROJECT_ROOT, regular), bold: bold ? path.resolve(PROJECT_ROOT, bold) : path.resolve(PROJECT_ROOT, regular) };
}
