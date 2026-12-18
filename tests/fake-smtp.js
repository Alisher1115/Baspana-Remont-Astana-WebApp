// Тестовый SMTP-сервер в процессе (node:net / node:tls) и самоподписанный сертификат без openssl:
// X.509 v3 собирается вручную (DER), подпись — node:crypto (ECDSA P-384 / SHA-384).
import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

// ---------------------------------------------------------------------------
// Сертификат
// ---------------------------------------------------------------------------

function der(tag, content) {
  const len = content.length;
  let head;
  if (len < 0x80) head = Buffer.from([tag, len]);
  else {
    const bytes = [];
    for (let n = len; n > 0; n >>= 8) bytes.unshift(n & 0xff);
    head = Buffer.from([tag, 0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([head, content]);
}
const seq = (...items) => der(0x30, Buffer.concat(items));
const set = (...items) => der(0x31, Buffer.concat(items));
const integer = (buf) => der(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
const octets = (buf) => der(0x04, buf);
const bits = (buf) => der(0x03, Buffer.concat([Buffer.from([0]), buf]));
const bool = (v) => der(0x01, Buffer.from([v ? 0xff : 0]));
const utf8 = (s) => der(0x0c, Buffer.from(s, 'utf8'));
const ctx = (n, content) => der(0xa0 + n, content);

function oid(dotted) {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return der(0x06, Buffer.from(out));
}

function utcTime(d) {
  const p = (n) => String(n).padStart(2, '0');
  const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return der(0x17, Buffer.from(s, 'ascii'));
}

/** Самоподписанный сертификат на DNS-имена и IP → { key, cert } в PEM. */
export function selfSignedCert({ dns = ['localhost'], ips = ['127.0.0.1'], days = 2 } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  const ecdsaSha384 = seq(oid('1.2.840.10045.4.3.3'));
  const name = seq(set(seq(oid('2.5.4.3'), utf8(dns[0] || 'test'))));
  const now = Date.now();
  const san = seq(
    ...dns.map((d) => der(0x82, Buffer.from(d, 'ascii'))),
    ...ips.map((ip) => der(0x87, Buffer.from(ip.split('.').map(Number)))),
  );
  const tbs = seq(
    ctx(0, integer(Buffer.from([2]))), // v3
    integer(crypto.randomBytes(8)),
    ecdsaSha384,
    name,
    seq(utcTime(new Date(now - 3600_000)), utcTime(new Date(now + days * 86400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    ctx(
      3,
      seq(
        seq(oid('2.5.29.19'), bool(true), octets(seq(bool(true)))), // basicConstraints: CA
        seq(oid('2.5.29.17'), octets(san)), // subjectAltName
      ),
    ),
  );
  const signature = crypto.sign('sha384', tbs, privateKey);
  const certDer = seq(tbs, ecdsaSha384, bits(signature));
  const b64 = certDer.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
  };
}

// ---------------------------------------------------------------------------
// SMTP-сервер
// ---------------------------------------------------------------------------

/**
 * startFakeSmtp(opts) → { port, host, sessions, messages, close() }
 * opts:
 *   tls: { key, cert }           — сертификат для STARTTLS / implicitTls
 *   implicitTls: true            — TLS сразу (как порт 465)
 *   starttls: true               — объявлять STARTTLS (нужен tls)
 *   auth: ['PLAIN', 'LOGIN']     — объявляемые механизмы ([] — без AUTH); authStyle: 'old' → «AUTH=LOGIN PLAIN»
 *   users: { login: password }   — кого пускать
 *   greeting: '220 …'            — приветствие (строка или null — молчать)
 *   reply: { [stage]: (arg, session) => 'NNN text' | undefined } — подмена ответов:
 *          stage: ehlo | starttls | auth | mail | rcpt | data | dataEnd | quit
 *   silent: { [stage]: true }    — не отвечать на команду (для таймаутов)
 *   injectAfterStarttls: '250 x' — дописать в тот же пакет, что «220 Ready» (проверка CVE-2011-0411)
 *   echoAuth: true               — в ответе на AUTH повторить команду целиком (как делают некоторые серверы)
 *   splitReplies: true           — многострочные ответы отправлять по частям
 * session: { tls, ehlo: [], authUser, mechanism, authPayloads: [], commands: [], mailFrom, rcpt: [], quit }
 * message: { session, mailFrom, rcpt, data } — data без dot-stuffing, с CRLF.
 */
export async function startFakeSmtp(opts = {}) {
  const sessions = [];
  const messages = [];
  const sockets = new Set();
  const auth = opts.auth ?? ['PLAIN', 'LOGIN'];
  const users = opts.users || {};
  const greeting = opts.greeting === undefined ? '220 fake.test ESMTP ready' : opts.greeting;

  function serve(rawSocket, startsSecure) {
    sockets.add(rawSocket);
    rawSocket.on('close', () => sockets.delete(rawSocket));
    rawSocket.on('error', () => {});
    const session = { tls: startsSecure, ehlo: [], authUser: null, mechanism: null, authPayloads: [], commands: [], rcpt: [], quit: false };
    sessions.push(session);
    let socket = rawSocket;
    let buffer = '';
    let mode = 'cmd';
    let dataLines = [];
    let pending = null; // ожидание строк AUTH LOGIN

    const write = (text) => {
      if (socket.destroyed) return;
      if (opts.splitReplies && text.length > 8) {
        const mid = Math.floor(text.length / 2);
        socket.write(text.slice(0, mid));
        setTimeout(() => !socket.destroyed && socket.write(text.slice(mid)), 5);
      } else socket.write(text);
    };
    const send = (line) => write(`${line}\r\n`);
    const custom = (stage, arg) => (opts.reply && opts.reply[stage] ? opts.reply[stage](arg, session) : undefined);

    function ehloReply(name) {
      session.ehlo.push(name);
      const lines = ['fake.test greets you', 'PIPELINING', 'SIZE 35882577'];
      if (opts.starttls && opts.tls && !session.tls) lines.push('STARTTLS');
      if (auth.length) lines.push(opts.authStyle === 'old' ? `AUTH=${auth.join(' ')}` : `AUTH ${auth.join(' ')}`);
      lines.push('8BITMIME');
      return lines.map((l, i) => `250${i === lines.length - 1 ? ' ' : '-'}${l}`).join('\r\n');
    }

    function checkLogin(user, pass, mechanism) {
      session.authPayloads.push({ mechanism, user, pass });
      if (Object.hasOwn(users, user) && users[user] === pass) {
        session.authUser = user;
        session.mechanism = mechanism;
        return '235 2.7.0 Accepted';
      }
      return '535 5.7.8 Username and Password not accepted';
    }

    function onLine(line) {
      if (mode === 'data') {
        if (line === '.') {
          mode = 'cmd';
          const data = dataLines.map((l) => (l.startsWith('.') ? l.slice(1) : l)).join('\r\n') + '\r\n';
          dataLines = [];
          if (opts.silent?.dataEnd) return;
          const r = custom('dataEnd', data);
          if (r) send(r);
          else {
            messages.push({ session, mailFrom: session.mailFrom, rcpt: [...session.rcpt], data });
            send('250 2.0.0 OK queued');
          }
          return;
        }
        dataLines.push(line);
        return;
      }
      session.commands.push(line);
      if (pending) {
        const step = pending;
        pending = null;
        if (step.stage === 'user') {
          pending = { stage: 'pass', user: Buffer.from(line, 'base64').toString('utf8') };
          send('334 UGFzc3dvcmQ6');
        } else {
          const r = custom('auth', line);
          send(r || checkLogin(step.user, Buffer.from(line, 'base64').toString('utf8'), 'LOGIN'));
        }
        return;
      }
      const [verb, ...restParts] = line.split(' ');
      const rest = restParts.join(' ');
      const cmd = verb.toUpperCase();
      const stageOf = { EHLO: 'ehlo', HELO: 'ehlo', STARTTLS: 'starttls', AUTH: 'auth', MAIL: 'mail', RCPT: 'rcpt', DATA: 'data', QUIT: 'quit' };
      if (opts.silent?.[stageOf[cmd]]) return;
      switch (cmd) {
        case 'EHLO': {
          const r = custom('ehlo', rest);
          write(`${r || ehloReply(rest)}\r\n`);
          return;
        }
        case 'HELO':
          session.ehlo.push(`HELO ${rest}`);
          send('250 fake.test');
          return;
        case 'STARTTLS': {
          const r = custom('starttls', rest);
          if (r) return send(r);
          if (!opts.tls) return send('502 5.5.1 Unrecognized command');
          socket.removeListener('data', onData);
          socket.write(`220 2.0.0 Ready to start TLS\r\n${opts.injectAfterStarttls ? `${opts.injectAfterStarttls}\r\n` : ''}`);
          const secure = new tls.TLSSocket(socket, { isServer: true, key: opts.tls.key, cert: opts.tls.cert });
          secure.on('error', () => {});
          secure.on('secure', () => {
            session.tls = true;
          });
          socket = secure;
          buffer = '';
          secure.on('data', onData);
          return;
        }
        case 'AUTH': {
          const [mech, initial] = rest.split(' ');
          const r = custom('auth', line);
          if (r) return send(opts.echoAuth ? `${r} (${line})` : r);
          if (opts.echoAuth) return send(`535 5.7.8 Authentication failed for: ${line}`);
          if (!auth.includes(String(mech).toUpperCase())) return send('504 5.5.4 Unrecognized authentication type');
          if (mech.toUpperCase() === 'PLAIN') {
            const [, user, pass] = Buffer.from(initial || '', 'base64').toString('utf8').split('\0');
            return send(checkLogin(user, pass, 'PLAIN'));
          }
          pending = { stage: 'user' };
          return send('334 VXNlcm5hbWU6');
        }
        case 'MAIL': {
          const r = custom('mail', rest);
          if (r) return send(r);
          session.mailFrom = /<([^>]*)>/.exec(rest)?.[1] ?? '';
          session.rcpt = [];
          return send('250 2.1.0 OK');
        }
        case 'RCPT': {
          const addr = /<([^>]*)>/.exec(rest)?.[1] ?? '';
          const r = custom('rcpt', addr);
          if (r) return send(r);
          session.rcpt.push(addr);
          return send('250 2.1.5 OK');
        }
        case 'DATA': {
          const r = custom('data', rest);
          if (r) return send(r);
          mode = 'data';
          return send('354 Go ahead');
        }
        case 'RSET':
          return send('250 OK');
        case 'QUIT':
          session.quit = true;
          if (opts.silent?.quit) return;
          socket.end('221 2.0.0 closing connection\r\n');
          return;
        default:
          send('502 5.5.2 Error: command not recognized');
      }
    }

    function onData(chunk) {
      buffer += chunk.toString('utf8');
      let i;
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        onLine(line);
      }
    }

    socket.on('data', onData);
    if (greeting !== null) write(`${greeting}\r\n`);
  }

  const server = opts.implicitTls
    ? tls.createServer({ key: opts.tls.key, cert: opts.tls.cert }, (s) => serve(s, true))
    : net.createServer((s) => serve(s, false));
  server.on('tlsClientError', () => {});
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    host: '127.0.0.1',
    port: server.address().port,
    sessions,
    messages,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/** Свободный порт, на котором никто не слушает (для «соединение отклонено»). */
export async function closedPort() {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

// ---------------------------------------------------------------------------
// Разбор письма
// ---------------------------------------------------------------------------

/**
 * RFC 2047: «=?UTF-8?B?…?= =?UTF-8?B?…?=» → текст. Пробелы между соседними словами игнорируются,
 * их байты склеиваются до декодирования UTF-8.
 */
export function decodeWords(value) {
  const v = String(value).replace(/\?=\s+=\?/g, '?==?');
  return v.replace(/(?:=\?UTF-8\?B\?[^?]*\?=)+/gi, (run) => {
    const bytes = [...run.matchAll(/=\?UTF-8\?B\?([^?]*)\?=/gi)].map((m) => Buffer.from(m[1], 'base64'));
    return Buffer.concat(bytes).toString('utf8');
  });
}

/** raw → { headers: Map(lower → [values, развёрнутые]), headerLines: [сырые строки], body } */
export function parseMail(raw) {
  const split = raw.indexOf('\r\n\r\n');
  const head = raw.slice(0, split);
  const body = raw.slice(split + 4);
  const headers = new Map();
  for (const line of head.replace(/\r\n[ \t]/g, ' ').split('\r\n')) {
    const i = line.indexOf(':');
    const name = line.slice(0, i).toLowerCase();
    headers.set(name, [...(headers.get(name) || []), line.slice(i + 1).trim()]);
  }
  return { headers, headerLines: head.split('\r\n'), body, get: (n) => headers.get(n.toLowerCase())?.[0] };
}

/** Части multipart/alternative → { 'text/plain': { headers, text, raw }, 'text/html': … } */
export function mimeParts(mail) {
  const boundary = /boundary="([^"]+)"/.exec(mail.get('content-type'))?.[1];
  const out = {};
  for (const chunk of mail.body.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith('--')) break;
    const part = parseMail(chunk.replace(/^\r\n/, ''));
    const type = /^([^;]+)/.exec(part.get('content-type'))[1].trim().toLowerCase();
    out[type] = { headers: part, raw: part.body, text: Buffer.from(part.body.replace(/\s+/g, ''), 'base64').toString('utf8') };
  }
  return out;
}
