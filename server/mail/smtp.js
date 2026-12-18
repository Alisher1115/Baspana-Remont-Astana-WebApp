// Минимальный SMTP-клиент без зависимостей (§8.2): TLS сразу (465) или STARTTLS (587),
// EHLO, AUTH PLAIN (фолбэк AUTH LOGIN), MAIL FROM / RCPT TO / DATA с dot-stuffing, QUIT.
// Сертификат сервера проверяется всегда (servername = SMTP_HOST, TLS ≥ 1.2). На каждую команду —
// таймаут 20 с (на ответ после точки в конце DATA — втрое больше). Пароль, токены AUTH и их эхо
// от сервера в тексты ошибок не попадают.
//
// Ошибки — SmtpError с полями:
//   stage     — 'connect' | 'tls' | 'greeting' | 'ehlo' | 'starttls' | 'auth' | 'mail' | 'rcpt' | 'data';
//   temporary — true для 4xx и сбоев сети (повторить позже), false для 5xx и ошибок настройки;
//   scope     — 'global': не зависит от письма (соединение, TLS, вход, отправитель, лимит отправки ящика,
//               ответ 421 и обрыв связи на любом шаге до точки в конце DATA) — остальные письма тоже не уйдут;
//               'message': сервер отказал именно этому письму (прочие ответы на RCPT/DATA, в том числе
//               «ящик получателя переполнен» x.2.2) или не ответил на точку в конце DATA.
import net from 'node:net';
import tls from 'node:tls';
import { buildMessage, MailError } from './message.js';

export { buildMessage, MailError };

const CRLF = '\r\n';
export const SMTP_TIMEOUT_MS = 20_000;
/** Ответ на QUIT ждём недолго: письмо уже принято. */
const QUIT_TIMEOUT_MS = 5_000;

export class SmtpError extends Error {
  constructor(message, { reply, command, stage = 'connect', temporary, scope } = {}) {
    super(message);
    this.name = 'SmtpError';
    this.code = 'SMTP_ERROR';
    if (reply) {
      this.smtpCode = reply.code;
      this.response = reply.text;
    }
    if (command) this.command = command;
    this.stage = stage;
    this.temporary = temporary ?? (reply ? reply.code < 500 : true);
    this.scope = scope ?? (stage === 'rcpt' || stage === 'data' ? 'message' : 'global');
  }
}

/** Чтение многострочных ответов «250-…» / «250 …» поверх сокета (в том числе после STARTTLS). */
class ReplyReader {
  constructor() {
    this.buffer = '';
    this.lines = [];
    this.replies = [];
    this.waiter = null;
    this.error = null;
    this.socket = null;
    this.onData = (chunk) => this.#push(chunk);
    this.onError = (err) => this.#fail(new SmtpError(`ошибка соединения: ${err.message}`, { temporary: !isCertError(err) }));
    this.onClose = () => this.#fail(new SmtpError('сервер закрыл соединение'));
  }

  attach(socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  detach() {
    const s = this.socket;
    if (!s) return;
    s.off('data', this.onData);
    s.off('error', this.onError);
    s.off('close', this.onClose);
    this.socket = null;
  }

  /** Есть непрочитанные данные (недопустимо перед STARTTLS-рукопожатием). */
  hasPending() {
    return this.buffer.length > 0 || this.lines.length > 0 || this.replies.length > 0;
  }

  #push(chunk) {
    this.buffer += chunk;
    let i;
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i).replace(/\r$/, '');
      this.buffer = this.buffer.slice(i + 1);
      const m = /^(\d{3})([ -]?)(.*)$/.exec(line);
      if (!m) {
        this.#fail(new SmtpError(`непонятный ответ сервера: ${line.slice(0, 200)}`));
        return;
      }
      this.lines.push(m[3]);
      if (m[2] !== '-') {
        this.replies.push({ code: Number(m[1]), lines: this.lines, text: `${m[1]} ${this.lines.join(' | ')}`.slice(0, 500) });
        this.lines = [];
      }
    }
    if (this.buffer.length > 64 * 1024) this.#fail(new SmtpError('слишком длинная строка ответа'));
    this.#deliver();
  }

  #deliver() {
    if (this.waiter && this.replies.length) {
      const { resolve, timer } = this.waiter;
      clearTimeout(timer);
      this.waiter = null;
      resolve(this.replies.shift());
    }
  }

  #fail(err) {
    if (!this.error) this.error = err;
    if (this.waiter) {
      const { reject, timer } = this.waiter;
      clearTimeout(timer);
      this.waiter = null;
      reject(this.error);
    }
  }

  /** Следующий ответ сервера; не пришёл за timeoutMs — SmtpError и соединение рвётся. */
  read(timeoutMs) {
    if (this.replies.length) return Promise.resolve(this.replies.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#fail(new SmtpError(`нет ответа ${secs(timeoutMs)} с`));
        this.socket?.destroy();
      }, timeoutMs);
      this.waiter = { resolve, reject, timer };
    });
  }
}

const noop = () => {};

/** Секунды для текста ошибки: 20000 → «20», 300 → «0.3». */
function secs(ms) {
  return String(Math.round(ms / 100) / 10);
}

/** Ошибка проверки сертификата сервера (самоподписанный, чужое имя, просрочен…) — это не временный сбой. */
function isCertError(err) {
  const code = String(err?.code || '');
  return /CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|ALTNAME|HOSTNAME/i.test(code);
}

/** На порту не TLS: обычно SMTP_SECURE=1 на порту 587 (там STARTTLS). */
function isNotTlsError(err) {
  return /WRONG_VERSION_NUMBER|PACKET_LENGTH_TOO_LONG|UNKNOWN_PROTOCOL|wrong version number|packet length too long/i.test(
    `${err?.code || ''} ${err?.message || ''}`,
  );
}

/**
 * Опции node:tls для SMTP-сервера host: проверка сертификата включена, имя для SNI и проверки —
 * SMTP_HOST (для IP — без SNI, сверяется IP в сертификате). Версия — самая новая, что умеют обе стороны
 * (с Gmail — TLS 1.3); TLS 1.2 допускается только для серверов, которые 1.3 не умеют (часть хостингов), ниже — нет.
 * extra (config.tls) — только из кода, например { ca } для тестового сервера.
 */
export function tlsOptionsFor(host, extra = {}) {
  return {
    host,
    servername: net.isIP(host) ? undefined : host,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    ...extra,
  };
}

function connectSocket({ host, port, secure, timeoutMs, tlsOptions }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let socket = null;
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('error', onError);
      if (err) {
        socket.on('error', noop); // поздние ошибки уже закрытого сокета не должны ронять процесс
        socket.destroy();
        reject(err);
      } else {
        resolve(socket);
      }
    };
    const onError = (err) => {
      if (secure && isNotTlsError(err)) {
        done(
          new SmtpError(
            `${host}:${port} отвечает не по TLS: ${err.message}. Для порта 587 (STARTTLS) нужен SMTP_SECURE=0, TLS сразу — порт 465`,
            { stage: 'tls', temporary: false },
          ),
        );
        return;
      }
      done(
        new SmtpError(`не удалось подключиться к ${host}:${port}: ${err.message}`, {
          stage: secure ? 'tls' : 'connect',
          temporary: !isCertError(err),
        }),
      );
    };
    try {
      socket = secure ? tls.connect({ port, ...tlsOptions }, () => done(null)) : net.connect({ host, port }, () => done(null));
    } catch (e) {
      reject(new SmtpError(`не удалось подключиться к ${host}:${port}: ${e.message}`, { temporary: false }));
      return;
    }
    socket.on('error', onError);
    timer = setTimeout(
      () => done(new SmtpError(`нет соединения с ${host}:${port} за ${secs(timeoutMs)} с`, { stage: secure ? 'tls' : 'connect' })),
      timeoutMs,
    );
  });
}

function upgradeToTls(socket, timeoutMs, tlsOptions) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let secure = null;
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      secure.off('error', onError);
      if (err) {
        secure.on('error', noop);
        secure.destroy();
        reject(err);
      } else {
        resolve(secure);
      }
    };
    const onError = (err) =>
      done(new SmtpError(`ошибка STARTTLS: ${err.message}`, { stage: 'starttls', temporary: !isCertError(err) }));
    try {
      secure = tls.connect({ ...tlsOptions, socket }, () => done(null));
    } catch (e) {
      reject(new SmtpError(`ошибка STARTTLS: ${e.message}`, { stage: 'starttls', temporary: false }));
      return;
    }
    secure.on('error', onError);
    timer = setTimeout(
      () => done(new SmtpError(`TLS-рукопожатие не завершилось за ${secs(timeoutMs)} с`, { stage: 'starttls' })),
      timeoutMs,
    );
  });
}

/** EHLO-ответ → Map «КЛЮЧЕВОЕ СЛОВО» → [параметры]; старая форма «AUTH=LOGIN PLAIN» тоже понимается. */
function parseCapabilities(reply) {
  const caps = new Map();
  for (const line of reply.lines.slice(1)) {
    const [first, ...rest] = line.trim().split(/\s+/);
    if (!first) continue;
    const eq = first.indexOf('=');
    const key = (eq > 0 ? first.slice(0, eq) : first).toUpperCase();
    const params = (eq > 0 ? [first.slice(eq + 1), ...rest] : rest).filter(Boolean).map((s) => s.toUpperCase());
    caps.set(key, [...new Set([...(caps.get(key) || []), ...params])]);
  }
  return caps;
}

function safeEhloName(name) {
  const s = String(name || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  // IP — только как address literal (RFC 5321 4.1.3)
  if (net.isIPv4(s)) return `[${s}]`;
  if (net.isIPv6(s)) return `[IPv6:${s}]`;
  if (/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(s) && s.length <= 253) return s;
  return 'localhost';
}

function isLoopback(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127\./.test(h) || /^::ffff:127\./.test(h);
}

/**
 * Нужен ли TLS: по умолчанию — для любого сервера, кроме локального (127.0.0.1, ::1, localhost):
 * без STARTTLS письмо (суммы, описания, ссылка отписки) и пароль ушли бы открытым текстом,
 * а злоумышленник в сети может просто вырезать STARTTLS из ответа EHLO.
 */
export function tlsRequired(host, config = {}) {
  if (config.requireTls === true) return true;
  if (config.requireTls === false || config.allowInsecureAuth) return false;
  return !isLoopback(host);
}

/**
 * Пароль приложения Google показывается как «abcd efgh ijkl mnop» и часто вставляется с пробелами
 * (иногда неразрывными) или с переводом строки в конце. Такой пароль (16 латинских букв группами
 * по 4) приводим к виду без пробелов; любой другой пароль передаётся как есть.
 */
export function normalizeSmtpPassword(pass) {
  const s = String(pass ?? '');
  if (/^\s*[A-Za-z]{4}(?:\s+[A-Za-z]{4}){3}\s*$/.test(s) || /^\s*[A-Za-z]{16}\s*$/.test(s)) return s.replace(/\s+/g, '');
  return s;
}

function looksLikeGmail(host, greeting) {
  return /(^|\.)(gmail|googlemail|google)\.com$/i.test(host) || /\bgsmtp\b|google/i.test(greeting || '');
}

/** Подсказка оператору к ошибке: что поправить в .env. */
function hintFor(stage, reply, { gmail, port, secure }) {
  const code = reply?.code;
  if (reply && isSendingLimitReply(reply.text)) {
    return 'исчерпан лимит отправки ящика (у Gmail — около 500 писем в сутки): отправка возобновится, когда лимит обновится';
  }
  if (stage === 'auth' && (code === 535 || code === 534 || code === 530)) {
    return gmail
      ? 'Gmail не принял вход: SMTP_USER — полный адрес …@gmail.com, SMTP_PASS — пароль приложения из 16 букв ' +
          '(myaccount.google.com/apppasswords, нужна двухэтапная аутентификация), а не обычный пароль'
      : 'сервер не принял вход: проверьте SMTP_USER и SMTP_PASS';
  }
  if (stage === 'auth' && code === 454) return 'сервер временно не принимает вход (часто — слишком много неудачных попыток); повторим позже';
  if (stage === 'mail' && code === 530) return 'сервер требует вход: задайте SMTP_USER и SMTP_PASS';
  if (stage === 'mail' && code >= 500) {
    return gmail
      ? 'Gmail не принял адрес отправителя: в MAIL_FROM — тот же адрес, что в SMTP_USER (или подтверждённый в Gmail псевдоним)'
      : 'сервер не принял адрес отправителя: проверьте MAIL_FROM (обычно — тот же ящик, что SMTP_USER)';
  }
  if (stage === 'greeting' && !reply && !secure && port === 465) return 'порт 465 — TLS сразу: SMTP_SECURE=1 (или не задавайте SMTP_SECURE)';
  return '';
}

/**
 * Лимит отправки самого ящика-отправителя — общий для всех писем и проходит сам: Gmail
 * «550 5.4.5 Daily user sending limit exceeded» (коды 4.4.5 / 5.4.5), у хостингов — «sending quota»,
 * «… exceeded the max emails per hour». Переполненный ящик получателя («552 5.2.2 Quota exceeded
 * (mailbox for user is full)», «over quota») сюда не относится: это отказ одному письму.
 */
export function isSendingLimitReply(text) {
  const s = String(text || '');
  if (/\b[45]\.2\.2\b|mailbox[^.]*full|over ?quota/i.test(s)) return false;
  return /\b[45]\.4\.5\b|sending (limit|quota)|\b(e-?mails?|messages?) per (hour|day)\b/i.test(s);
}

/** Точка в начале строки удваивается; переводы строк → CRLF; в конце «CRLF.CRLF». */
export function dotStuff(raw) {
  const lines = String(raw).replace(/\r\n|\r|\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return `${lines.map((l) => (l.startsWith('.') ? `.${l}` : l)).join(CRLF)}${CRLF}.${CRLF}`;
}

/**
 * Отправляет письмо.
 * config: { host, port?, secure?, user?, pass?, ehloName?, timeoutMs?, tls?: доп. опции node:tls (только из кода),
 *           requireTls? — true/false вместо правила «TLS обязателен, кроме localhost»; allowInsecureAuth — то же, что requireTls: false }
 * envelope: { from, to: string[], raw } — raw уже собран buildMessage().
 * Возвращает { response } — ответ сервера на конец DATA.
 */
export async function smtpSend(config, { from, to, raw }) {
  const host = String(config.host || '').trim();
  if (!host) throw new SmtpError('SMTP: не задан SMTP_HOST', { temporary: false });
  const secure = config.secure === true || config.secure === 1 || /^(1|true|yes|on)$/i.test(String(config.secure ?? ''));
  const port = Number(config.port) || (secure ? 465 : 587);
  const timeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : SMTP_TIMEOUT_MS;
  const tlsOptions = tlsOptionsFor(host, config.tls || {});
  const ehlo = safeEhloName(config.ehloName);
  const user = config.user ? String(config.user) : '';
  const pass = normalizeSmtpPassword(config.pass);
  const mustTls = tlsRequired(host, config);
  const reader = new ReplyReader();

  // Что нельзя показывать в ошибках, даже если сервер повторит это в ответе.
  const secrets = [];
  const redact = (s, stage) => {
    let out = String(s);
    for (const x of secrets) if (x.length >= 4) out = out.split(x).join('***');
    // эхо AUTH-команды могло прийти обрезанным — длинные base64-подобные куски на этапе входа скрываем
    if (stage === 'auth') out = out.replace(/[A-Za-z0-9+/]{16,}={0,2}/g, '***');
    return out;
  };

  let greetingText = '';
  const fail = (message, opts = {}) => {
    const hint = hintFor(opts.stage, opts.reply, { gmail: looksLikeGmail(host, greetingText), port, secure });
    // молчание на порту 465 без TLS — ошибка настройки, а не временный сбой
    const misconfigured = opts.stage === 'greeting' && !opts.reply && Boolean(hint);
    return new SmtpError(`SMTP: ${message}${hint ? `. ${hint}` : ''}`, misconfigured ? { ...opts, temporary: false } : opts);
  };

  let socket;
  try {
    socket = await connectSocket({ host, port, secure, timeoutMs, tlsOptions });
  } catch (e) {
    throw Object.assign(e, { message: `SMTP: ${e.message}` });
  }
  reader.attach(socket);
  let tlsActive = secure;

  /**
   * Команда (null — только ждать ответ) → ответ с одним из codes, иначе SmtpError этапа stage.
   * afterData — ждём ответ на точку в конце DATA: письмо уже передано и, может быть, принято.
   */
  const expect = async (command, { label, stage, codes, timeout = timeoutMs, afterData = false }) => {
    if (command !== null) socket.write(`${command}${CRLF}`);
    let reply;
    try {
      reply = await reader.read(timeout);
    } catch (e) {
      // Сбой сети или таймаут: письмо не отправлено, повторим позже. До точки в конце DATA это беда
      // соединения, а не письма (scope 'global': пауза рассылки, попытки не тратятся); после точки —
      // повторяем только это письмо (оно могло уже уйти).
      throw fail(`${redact(e.message, stage)} (${label})`, {
        stage,
        temporary: e.temporary ?? true,
        scope: afterData ? 'message' : 'global',
      });
    }
    if (!codes.includes(reply.code)) {
      const text = redact(reply.text, stage);
      const safeReply = { code: reply.code, text };
      let temporary = reply.code < 500;
      let scope;
      // 421 — сервер закрывает канал целиком (RFC 5321 3.8), лимит отправки — ящика, а не письма:
      // на любом шаге это общая временная ошибка.
      if (reply.code === 421 || isSendingLimitReply(reply.text)) {
        temporary = true;
        scope = 'global';
      }
      throw fail(`${label} → ${text}`, { reply: safeReply, command: label, stage, temporary, scope });
    }
    return reply;
  };

  const hello = async () => {
    try {
      return parseCapabilities(await expect(`EHLO ${ehlo}`, { label: 'EHLO', stage: 'ehlo', codes: [250] }));
    } catch (e) {
      // HELO — только если сервер не знает EHLO (500/502/504), а не при 421/554
      if (!(e instanceof SmtpError) || ![500, 501, 502, 504].includes(e.smtpCode)) throw e;
      await expect(`HELO ${ehlo}`, { label: 'HELO', stage: 'ehlo', codes: [250] });
      return new Map();
    }
  };

  try {
    const greeting = await expect(null, { label: 'приветствие', stage: 'greeting', codes: [220] });
    greetingText = greeting.text;
    let caps = await hello();

    if (!tlsActive && caps.has('STARTTLS')) {
      await expect('STARTTLS', { label: 'STARTTLS', stage: 'starttls', codes: [220] });
      // Данные, пришедшие до рукопожатия, — признак внедрения команд (CVE-2011-0411-подобное).
      if (reader.hasPending()) throw fail('лишние данные сервера перед STARTTLS', { stage: 'starttls', temporary: false });
      reader.detach();
      const plain = socket;
      socket = await upgradeToTls(plain, timeoutMs, tlsOptions).catch((e) => {
        plain.on('error', noop);
        plain.destroy();
        throw Object.assign(e, { message: `SMTP: ${e.message}` });
      });
      reader.attach(socket);
      tlsActive = true;
      caps = await hello(); // RFC 3207: после STARTTLS всё, что сервер сказал раньше, забывается
    }

    // Без TLS дальше нельзя (ни пароль, ни письмо) — кроме локального сервера или явного requireTls: false.
    if (!tlsActive && mustTls) {
      throw fail(
        `сервер ${host}:${port} не предлагает STARTTLS, а без шифрования ни пароль, ни письмо не отправляем ` +
          '(порт 465 — TLS сразу: SMTP_SECURE=1)',
        { stage: 'starttls', temporary: false },
      );
    }

    if (user) {
      const mechs = caps.get('AUTH') || [];
      const plainToken = Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64');
      const passToken = Buffer.from(pass, 'utf8').toString('base64');
      secrets.push(plainToken, passToken, pass);
      let authed = false;
      if (mechs.includes('PLAIN') || !mechs.includes('LOGIN')) {
        try {
          await expect(`AUTH PLAIN ${plainToken}`, { label: 'AUTH PLAIN', stage: 'auth', codes: [235] });
          authed = true;
        } catch (e) {
          // LOGIN — только если сервер не принял сам механизм PLAIN (500/501/502/504), а не неверный пароль:
          // лишняя неудачная попытка входа приближает блокировку ящика.
          if (!(e instanceof SmtpError) || ![500, 501, 502, 504].includes(e.smtpCode) || !mechs.includes('LOGIN')) throw e;
        }
      }
      if (!authed) {
        await expect('AUTH LOGIN', { label: 'AUTH LOGIN', stage: 'auth', codes: [334] });
        await expect(Buffer.from(user, 'utf8').toString('base64'), { label: 'AUTH LOGIN (логин)', stage: 'auth', codes: [334] });
        await expect(passToken, { label: 'AUTH LOGIN (пароль)', stage: 'auth', codes: [235] });
      }
    }

    await expect(`MAIL FROM:<${from}>`, { label: 'MAIL FROM', stage: 'mail', codes: [250] });
    for (const rcpt of to) await expect(`RCPT TO:<${rcpt}>`, { label: 'RCPT TO', stage: 'rcpt', codes: [250, 251] });
    await expect('DATA', { label: 'DATA', stage: 'data', codes: [354] });
    socket.write(dotStuff(raw));
    // RFC 5321 4.5.3.2: сервер может долго проверять письмо после точки — ждём дольше обычного
    const final = await expect(null, { label: 'конец DATA', stage: 'data', codes: [250], timeout: timeoutMs * 3, afterData: true });
    try {
      await expect('QUIT', { label: 'QUIT', stage: 'quit', codes: [221], timeout: Math.min(timeoutMs, QUIT_TIMEOUT_MS) });
    } catch {
      // письмо уже принято — ответ на QUIT не важен
    }
    return { response: final.text };
  } finally {
    reader.detach();
    socket.on('error', noop); // после detach — поздние EPIPE/ECONNRESET не должны ронять процесс
    socket.end();
    socket.destroy();
  }
}

/**
 * Собирает и отправляет письмо одной функцией.
 * smtp: { host, port, secure, user, pass, from, replyTo?, ehloName?, timeoutMs?, tls?, requireTls? }
 * message: { to, subject, text, html?, headers? }
 */
export async function sendMail(smtp, message) {
  const built = buildMessage({ ...message, from: message.from || smtp.from, replyTo: message.replyTo || smtp.replyTo });
  const result = await smtpSend(smtp, { from: built.from, to: built.to, raw: built.raw });
  return { messageId: built.messageId, response: result.response };
}
