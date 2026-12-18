// Минимальный SMTP-клиент без зависимостей (§8.2): TLS сразу (465) или STARTTLS (587),
// EHLO, AUTH PLAIN (фолбэк AUTH LOGIN), MAIL FROM / RCPT TO / DATA с dot-stuffing, QUIT.
// Таймаут бездействия — 20 с. Пароли и токены в тексты ошибок не попадают.
import net from 'node:net';
import tls from 'node:tls';
import { buildMessage, MailError } from './message.js';

export { buildMessage, MailError };

const CRLF = '\r\n';
export const SMTP_TIMEOUT_MS = 20_000;

export class SmtpError extends Error {
  constructor(message, { reply, command } = {}) {
    super(message);
    this.name = 'SmtpError';
    this.code = 'SMTP_ERROR';
    if (reply) {
      this.smtpCode = reply.code;
      this.response = reply.text;
    }
    if (command) this.command = command;
  }
}

/** Чтение многострочных ответов «250-…» / «250 …» поверх сокета (в том числе после STARTTLS). */
class ReplyReader {
  constructor(timeoutMs) {
    this.timeoutMs = timeoutMs;
    this.buffer = '';
    this.lines = [];
    this.replies = [];
    this.waiter = null;
    this.error = null;
    this.socket = null;
    this.onData = (chunk) => this.#push(chunk);
    this.onError = (err) => this.#fail(new SmtpError(`SMTP: ошибка соединения: ${err.message}`));
    this.onClose = () => this.#fail(new SmtpError('SMTP: сервер закрыл соединение'));
    this.onTimeout = () => {
      this.#fail(new SmtpError(`SMTP: нет ответа ${secs(this.timeoutMs)} с`));
      this.socket?.destroy();
    };
  }

  attach(socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.setTimeout(this.timeoutMs);
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
    socket.on('timeout', this.onTimeout);
  }

  detach() {
    const s = this.socket;
    if (!s) return;
    s.off('data', this.onData);
    s.off('error', this.onError);
    s.off('close', this.onClose);
    s.off('timeout', this.onTimeout);
    s.setTimeout(0);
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
        this.#fail(new SmtpError(`SMTP: непонятный ответ сервера: ${line.slice(0, 200)}`));
        return;
      }
      this.lines.push(m[3]);
      if (m[2] !== '-') {
        this.replies.push({ code: Number(m[1]), lines: this.lines, text: `${m[1]} ${this.lines.join(' | ')}`.slice(0, 500) });
        this.lines = [];
      }
    }
    if (this.buffer.length > 64 * 1024) this.#fail(new SmtpError('SMTP: слишком длинная строка ответа'));
    this.#deliver();
  }

  #deliver() {
    if (this.waiter && this.replies.length) {
      const { resolve } = this.waiter;
      this.waiter = null;
      resolve(this.replies.shift());
    }
  }

  #fail(err) {
    if (!this.error) this.error = err;
    if (this.waiter) {
      const { reject } = this.waiter;
      this.waiter = null;
      reject(this.error);
    }
  }

  read() {
    if (this.replies.length) return Promise.resolve(this.replies.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }
}

const noop = () => {};

/** Секунды для текста ошибки: 20000 → «20», 300 → «0.3». */
function secs(ms) {
  return String(Math.round(ms / 100) / 10);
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
    const onError = (err) => done(new SmtpError(`SMTP: не удалось подключиться к ${host}:${port}: ${err.message}`));
    try {
      socket = secure
        ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, ...tlsOptions }, () => done(null))
        : net.connect({ host, port }, () => done(null));
    } catch (e) {
      reject(new SmtpError(`SMTP: не удалось подключиться к ${host}:${port}: ${e.message}`));
      return;
    }
    socket.on('error', onError);
    timer = setTimeout(() => done(new SmtpError(`SMTP: нет соединения с ${host}:${port} за ${secs(timeoutMs)} с`)), timeoutMs);
  });
}

function upgradeToTls(socket, host, timeoutMs, tlsOptions) {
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
    const onError = (err) => done(new SmtpError(`SMTP: ошибка STARTTLS: ${err.message}`));
    try {
      secure = tls.connect({ socket, servername: net.isIP(host) ? undefined : host, ...tlsOptions }, () => done(null));
    } catch (e) {
      reject(new SmtpError(`SMTP: ошибка STARTTLS: ${e.message}`));
      return;
    }
    secure.on('error', onError);
    timer = setTimeout(() => done(new SmtpError(`SMTP: TLS-рукопожатие не завершилось за ${secs(timeoutMs)} с`)), timeoutMs);
  });
}

function parseCapabilities(reply) {
  const caps = new Map();
  for (const line of reply.lines.slice(1)) {
    const [key, ...rest] = line.trim().split(/\s+/);
    if (key) caps.set(key.toUpperCase(), rest.map((s) => s.toUpperCase()));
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
  return host === 'localhost' || host === '::1' || /^127\./.test(host);
}

/** Точка в начале строки удваивается; переводы строк → CRLF; в конце «CRLF.CRLF». */
export function dotStuff(raw) {
  const lines = String(raw).replace(/\r?\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return `${lines.map((l) => (l.startsWith('.') ? `.${l}` : l)).join(CRLF)}${CRLF}.${CRLF}`;
}

/**
 * Отправляет письмо.
 * config: { host, port?, secure?, user?, pass?, ehloName?, timeoutMs?, tls?: доп. опции node:tls,
 *           allowInsecureAuth? — разрешить AUTH без TLS (по умолчанию только для localhost) }
 * envelope: { from, to: string[], raw } — raw уже собран buildMessage().
 * Возвращает { response } — последний ответ сервера на DATA.
 */
export async function smtpSend(config, { from, to, raw }) {
  const host = String(config.host || '').trim();
  if (!host) throw new SmtpError('SMTP: не задан SMTP_HOST');
  const secure = config.secure === true || config.secure === 1 || /^(1|true|yes)$/i.test(String(config.secure ?? ''));
  const port = Number(config.port) || (secure ? 465 : 587);
  const timeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : SMTP_TIMEOUT_MS;
  const tlsOptions = config.tls || {};
  const ehlo = safeEhloName(config.ehloName);
  const reader = new ReplyReader(timeoutMs);

  let socket = await connectSocket({ host, port, secure, timeoutMs, tlsOptions });
  reader.attach(socket);
  let tlsActive = secure;

  const expect = async (command, label, codes) => {
    if (command !== null) socket.write(`${command}${CRLF}`);
    const reply = await reader.read();
    if (!codes.includes(reply.code)) {
      throw new SmtpError(`SMTP: ${label} → ${reply.text}`, { reply, command: label });
    }
    return reply;
  };

  const hello = async () => {
    try {
      return parseCapabilities(await expect(`EHLO ${ehlo}`, 'EHLO', [250]));
    } catch (e) {
      if (!(e instanceof SmtpError) || !e.smtpCode) throw e;
      await expect(`HELO ${ehlo}`, 'HELO', [250]);
      return new Map();
    }
  };

  try {
    await expect(null, 'приветствие', [220]);
    let caps = await hello();

    if (!tlsActive && caps.has('STARTTLS')) {
      await expect('STARTTLS', 'STARTTLS', [220]);
      // Данные, пришедшие до рукопожатия, — признак внедрения команд (CVE-2011-0411-подобное).
      if (reader.hasPending()) throw new SmtpError('SMTP: лишние данные сервера перед STARTTLS');
      reader.detach();
      socket = await upgradeToTls(socket, host, timeoutMs, tlsOptions);
      reader.attach(socket);
      tlsActive = true;
      caps = await hello();
    }

    if (config.user) {
      if (!tlsActive && !(config.allowInsecureAuth || isLoopback(host))) {
        throw new SmtpError('SMTP: сервер не поддерживает STARTTLS, отправка пароля открытым текстом запрещена');
      }
      const mechs = caps.get('AUTH') || [];
      const user = String(config.user);
      const pass = String(config.pass ?? '');
      let authed = false;
      if (mechs.includes('PLAIN') || !mechs.includes('LOGIN')) {
        const token = Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64');
        try {
          await expect(`AUTH PLAIN ${token}`, 'AUTH PLAIN', [235]);
          authed = true;
        } catch (e) {
          // 504/534/535 — пробуем LOGIN, если сервер его объявил
          if (!(e instanceof SmtpError) || !e.smtpCode || !mechs.includes('LOGIN')) throw e;
        }
      }
      if (!authed) {
        await expect('AUTH LOGIN', 'AUTH LOGIN', [334]);
        await expect(Buffer.from(user, 'utf8').toString('base64'), 'AUTH LOGIN (логин)', [334]);
        await expect(Buffer.from(pass, 'utf8').toString('base64'), 'AUTH LOGIN (пароль)', [235]);
      }
    }

    await expect(`MAIL FROM:<${from}>`, 'MAIL FROM', [250]);
    for (const rcpt of to) await expect(`RCPT TO:<${rcpt}>`, `RCPT TO <${rcpt}>`, [250, 251]);
    await expect('DATA', 'DATA', [354]);
    socket.write(dotStuff(raw));
    const final = await expect(null, 'конец DATA', [250]);
    try {
      await expect('QUIT', 'QUIT', [221]);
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
 * smtp: { host, port, secure, user, pass, from, ehloName?, timeoutMs?, tls?, allowInsecureAuth? }
 * message: { to, subject, text, html?, headers? }
 */
export async function sendMail(smtp, message) {
  const built = buildMessage({ ...message, from: message.from || smtp.from });
  const result = await smtpSend(smtp, { from: built.from, to: built.to, raw: built.raw });
  return { messageId: built.messageId, response: result.response };
}
