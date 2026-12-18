// npm run mail:test (scripts/test-mail.js): тестовое письмо через ту же почту, что и кабинет (§8.2).
// Скрипт запускается отдельным процессом против поддельного SMTP-сервера на 127.0.0.1 (node:net):
// письмо доходит с нужной темой, при пустом SMTP_HOST — код 1 и подсказка, пароль не печатается.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { explainError, redact, configWarnings, buildTestMessage } from '../scripts/test-mail.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'test-mail.js');
const PUBLIC_URL = 'https://baspana-remont.duckdns.org';
const USER = 'sender@gmail.com';
const PASS = 'qwertyuiopasdfgh'; // как пароль приложения Google: 16 латинских букв
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

const GMAIL_535 =
  '535-5.7.8 Username and Password not accepted. For more information, go to\r\n' +
  '535 5.7.8  https://support.google.com/mail/?p=BadCredentials a1b2c3 - gsmtp';
const GMAIL_534 =
  '534-5.7.9 Application-specific password required. For more information, go to\r\n' +
  '534 5.7.9  https://support.google.com/mail/?p=InvalidSecondFactor a1b2c3 - gsmtp';

/**
 * Поддельный SMTP-сервер: EHLO (без STARTTLS), AUTH PLAIN/LOGIN, MAIL FROM, RCPT TO, DATA, QUIT.
 * opts.authReply — ответ на пароль (по умолчанию 235). Каждое соединение — запись в sessions.
 */
function fakeSmtp({ authReply = '235 2.7.0 Accepted' } = {}) {
  const sessions = [];
  const server = net.createServer((socket) => {
    const s = { ehlo: null, auth: [], mailFrom: null, rcpt: [], data: null };
    sessions.push(s);
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    const send = (text) => socket.write(`${text}\r\n`);
    let buf = '';
    let dataLines = null;
    let login = null; // шаги AUTH LOGIN: 'user' → 'pass'
    let loginUser = '';
    send('220 fake.smtp.test ESMTP ready');
    socket.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (dataLines) {
          if (line === '.') {
            s.data = dataLines.join('\r\n');
            dataLines = null;
            send('250 2.0.0 OK 1766080000 fake-queue-id-42 - gsmtp');
          } else dataLines.push(line.startsWith('..') ? line.slice(1) : line);
          continue;
        }
        if (login === 'user') {
          loginUser = Buffer.from(line, 'base64').toString('utf8');
          login = 'pass';
          send('334 UGFzc3dvcmQ6');
          continue;
        }
        if (login === 'pass') {
          s.auth.push(`\0${loginUser}\0${Buffer.from(line, 'base64').toString('utf8')}`);
          login = null;
          send(authReply);
          continue;
        }
        let m;
        if ((m = /^EHLO (.+)$/i.exec(line))) {
          s.ehlo = m[1];
          send('250-fake.smtp.test at your service\r\n250-SIZE 35882577\r\n250-AUTH LOGIN PLAIN\r\n250 8BITMIME');
        } else if ((m = /^AUTH PLAIN (\S+)$/i.exec(line))) {
          s.auth.push(Buffer.from(m[1], 'base64').toString('utf8'));
          send(authReply);
        } else if (/^AUTH LOGIN$/i.test(line)) {
          login = 'user';
          send('334 VXNlcm5hbWU6');
        } else if ((m = /^MAIL FROM:<([^>]*)>/i.exec(line))) {
          s.mailFrom = m[1];
          send('250 2.1.0 OK');
        } else if ((m = /^RCPT TO:<([^>]*)>/i.exec(line))) {
          s.rcpt.push(m[1]);
          send('250 2.1.5 OK');
        } else if (/^DATA$/i.test(line)) {
          dataLines = [];
          send('354 Go ahead');
        } else if (/^QUIT$/i.test(line)) {
          send('221 2.0.0 closing connection');
          socket.end();
        } else {
          send('502 5.5.1 Unrecognized command');
        }
      }
    });
  });
  return {
    sessions,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * Запускает scripts/test-mail.js отдельным процессом. Все переменные почты задаются явно
 * (пустая строка тоже): тогда .env в корне проекта, если он есть, их не подменит (loadDotEnv).
 */
function runScript(args, vars = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(SMTP_|MAIL_FROM$|PUBLIC_URL$|PORT$|NODE_TEST_CONTEXT$|NODE_OPTIONS$)/.test(k)) delete env[k];
  Object.assign(
    env,
    { SMTP_HOST: '', SMTP_PORT: '', SMTP_SECURE: '', SMTP_USER: '', SMTP_PASS: '', MAIL_FROM: '', PUBLIC_URL: PUBLIC_URL, PORT: '' },
    vars,
  );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), 30_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, all: `${stdout}\n${stderr}` });
    });
  });
}

/** Заголовки письма (свёрнутые строки склеены) и части тела по Content-Type. */
function parseMail(raw) {
  const [head, ...rest] = raw.split('\r\n\r\n');
  const headers = {};
  for (const line of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
    const i = line.indexOf(':');
    headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  const body = rest.join('\r\n\r\n');
  const part = (type) => {
    const re = new RegExp(`Content-Type: ${type}; charset=UTF-8\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+)`);
    const m = re.exec(body);
    return m ? Buffer.from(m[1].replace(/\r\n/g, ''), 'base64').toString('utf8') : null;
  };
  return { headers, text: part('text/plain'), html: part('text/html') };
}

/** RFC 2047: «=?UTF-8?B?…?= =?UTF-8?B?…?=» → строка. */
function decodeWords(value) {
  return value.replace(/=\?UTF-8\?B\?([^?]*)\?=\s*/gi, (_, b) => Buffer.from(b, 'base64').toString('utf8')).trim();
}

/** Пароль не должен появиться в выводе ни как есть, ни в base64 (как он уходит в AUTH). */
function assertNoPassword(output) {
  for (const secret of [PASS, b64(PASS), b64(`\0${USER}\0${PASS}`)]) {
    assert.ok(!output.includes(secret), `в выводе нет пароля (${secret.slice(0, 4)}…)`);
  }
}

describe('npm run mail:test — тестовое письмо', () => {
  const smtp = fakeSmtp();
  let port;
  before(async () => {
    port = await smtp.listen();
  });
  after(() => smtp.close());

  const vars = () => ({
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(port),
    SMTP_SECURE: '0',
    SMTP_USER: USER,
    SMTP_PASS: PASS,
    MAIL_FROM: `Baspana Remont Astana <${USER}>`,
  });

  it('отправляет письмо через SMTP из настроек: код 0, тема «проверка почты», код проверки в теме и тексте', async () => {
    const before = smtp.sessions.length;
    const r = await runScript(['--to', 'client@example.com'], vars());
    assert.equal(r.code, 0, r.all);
    assert.equal(smtp.sessions.length, before + 1, 'одно соединение');
    const s = smtp.sessions.at(-1);
    assert.equal(s.ehlo, 'baspana-remont.duckdns.org', 'EHLO — имя из PUBLIC_URL, как у кабинета');
    assert.deepEqual(s.auth, [`\0${USER}\0${PASS}`], 'вход с SMTP_USER и SMTP_PASS');
    assert.equal(s.mailFrom, USER);
    assert.deepEqual(s.rcpt, ['client@example.com']);
    assert.ok(s.data, 'письмо передано (DATA)');

    const mail = parseMail(s.data);
    const subject = decodeWords(mail.headers.subject);
    assert.match(subject, /^Baspana Remont Astana: проверка почты \(код [0-9A-F]{6}\)$/);
    const code = /\(код ([0-9A-F]{6})\)/.exec(subject)[1];
    assert.match(mail.headers.from, /^"?Baspana Remont Astana"? <sender@gmail\.com>$/);
    assert.match(mail.headers['content-type'], /^multipart\/alternative/);
    assert.equal(mail.headers['auto-submitted'], 'auto-generated');
    assert.ok(mail.text.includes(`Код проверки: ${code}`), 'код в тексте');
    assert.ok(mail.text.includes('ә ғ қ ң ө ұ ү һ і'), 'казахские буквы в тексте');
    assert.ok(mail.text.includes(PUBLIC_URL), 'адрес кабинета');
    assert.ok(mail.html.includes(code) && mail.html.includes('<html lang="ru">'), 'HTML-часть');
    assert.ok(!mail.text.includes(PASS) && !mail.html.includes(PASS), 'пароля нет в письме');

    assert.ok(r.stdout.includes('Готово'), r.stdout);
    assert.ok(r.stdout.includes(code), 'код проверки напечатан, чтобы найти письмо');
    assert.ok(r.stdout.includes('127.0.0.1') && r.stdout.includes(USER), 'сводка настроек');
    assert.ok(r.stdout.includes('задан (не показывается)'));
    assertNoPassword(r.all);
  });

  it('--lang kk: тема и текст на казахском', async () => {
    const r = await runScript(['--to', 'client@example.com', '--lang', 'kk'], vars());
    assert.equal(r.code, 0, r.all);
    const mail = parseMail(smtp.sessions.at(-1).data);
    assert.match(decodeWords(mail.headers.subject), /^Baspana Remont Astana: поштаны тексеру \(код [0-9A-F]{6}\)$/);
    assert.ok(mail.text.startsWith('Сәлеметсіз бе!'), mail.text);
    assert.ok(mail.text.includes('Тексеру коды:'));
    assert.ok(mail.html.includes('<html lang="kk">'));
    assertNoPassword(r.all);
  });

  it('пустой SMTP_HOST → код 1, подсказка про настройку Gmail, соединения нет', async () => {
    const before = smtp.sessions.length;
    const r = await runScript(['--to', 'client@example.com'], { ...vars(), SMTP_HOST: '' });
    assert.equal(r.code, 1);
    assert.equal(smtp.sessions.length, before, 'к серверу не подключались');
    assert.match(r.stderr, /SMTP_HOST пуст/);
    assert.match(r.stderr, /SMTP_HOST=smtp\.gmail\.com/);
    assert.match(r.stderr, /SMTP_SECURE=1/);
    assert.match(r.stderr, /myaccount\.google\.com\/apppasswords/);
    assert.match(r.stderr, /baspana-set-smtp-pass/);
    assertNoPassword(r.all);
  });

  it('без --to или с неизвестным языком → код 1 и подсказка по запуску', async () => {
    const noTo = await runScript([], vars());
    assert.equal(noTo.code, 1);
    assert.match(noTo.stderr, /--to/);
    const badLang = await runScript(['--to', 'client@example.com', '--lang', 'en'], vars());
    assert.equal(badLang.code, 1);
    assert.match(badLang.stderr, /ru или kk/);
  });
});

describe('npm run mail:test — понятные ошибки, пароль не печатается', () => {
  it('Gmail 535 (BadCredentials) → код 1, подсказка про пароль приложения и двухэтапную аутентификацию', async (t) => {
    const smtp = fakeSmtp({ authReply: GMAIL_535 });
    const port = await smtp.listen();
    t.after(() => smtp.close());
    const r = await runScript(['--to', 'client@example.com'], {
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(port),
      SMTP_SECURE: '0',
      SMTP_USER: USER,
      SMTP_PASS: PASS,
      MAIL_FROM: `Baspana Remont Astana <${USER}>`,
    });
    assert.equal(r.code, 1, r.all);
    const s = smtp.sessions.at(-1);
    assert.ok(s.auth.length >= 1 && s.auth.every((a) => a === `\0${USER}\0${PASS}`), 'пароль ушёл серверу (PLAIN, затем LOGIN)');
    assert.equal(s.data, null, 'письмо не передано');
    assert.match(r.stderr, /Не удалось отправить письмо: .*535/);
    assert.match(r.stderr, /пароль приложения/);
    assert.match(r.stderr, /2-Step Verification/);
    assertNoPassword(r.all);
  });

  it('Gmail 534 5.7.9 → «Gmail требует пароль приложения»', async (t) => {
    const smtp = fakeSmtp({ authReply: GMAIL_534 });
    const port = await smtp.listen();
    t.after(() => smtp.close());
    const r = await runScript(['--to', 'client@example.com'], {
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(port),
      SMTP_SECURE: '0',
      SMTP_USER: USER,
      SMTP_PASS: 'Обычный пароль 123',
      MAIL_FROM: USER,
    });
    assert.equal(r.code, 1, r.all);
    assert.match(r.stderr, /Gmail требует пароль приложения/);
    assert.match(r.stderr, /myaccount\.google\.com\/apppasswords/);
    assert.ok(!r.all.includes('Обычный пароль 123'), 'пароль не напечатан');
  });

  it('сервер повторил пароль в ответе → в выводе он скрыт', async (t) => {
    const smtp = fakeSmtp({ authReply: `535 5.7.8 bad password ${PASS} / ${b64(PASS)}` });
    const port = await smtp.listen();
    t.after(() => smtp.close());
    const r = await runScript(['--to', 'client@example.com'], {
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(port),
      SMTP_SECURE: '0',
      SMTP_USER: USER,
      SMTP_PASS: PASS,
      MAIL_FROM: USER,
    });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /bad password \*\*\*/);
    assertNoPassword(r.all);
  });

  it('SMTP_SECURE=1 на порт без TLS → подсказка про пару порт / SMTP_SECURE', async (t) => {
    const smtp = fakeSmtp();
    const port = await smtp.listen();
    t.after(() => smtp.close());
    const r = await runScript(['--to', 'client@example.com'], {
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(port),
      SMTP_SECURE: '1',
      SMTP_USER: USER,
      SMTP_PASS: PASS,
      MAIL_FROM: USER,
    });
    assert.equal(r.code, 1, r.all);
    assert.match(r.stderr, /Порт 465 — с SMTP_SECURE=1/);
    assertNoPassword(r.all);
  });
});

describe('scripts/test-mail.js: подсказки и защита пароля (без сети)', () => {
  const gmail = { host: 'smtp.gmail.com', port: 465, secure: true, user: USER, pass: PASS, from: `Baspana Remont Astana <${USER}>` };

  it('таймаут соединения → закрытый порт, команда nc и SMTP_PORT=587', () => {
    const { hints } = explainError(new Error('SMTP: нет соединения с smtp.gmail.com:465 за 20 с'), gmail);
    const text = hints.join('\n');
    assert.match(text, /таймаут/);
    assert.match(text, /nc -vz -w 5 smtp\.gmail\.com 465/);
    assert.match(text, /SMTP_PORT=587 и SMTP_SECURE=0/);
  });

  it('ошибки сертификата → имя сервера, время, ca-certificates', () => {
    for (const msg of [
      'SMTP: не удалось подключиться к smtp.gmail.com:465: certificate has expired',
      'SMTP: не удалось подключиться к 142.250.1.1:465: self-signed certificate in certificate chain',
      "SMTP: ошибка STARTTLS: Hostname/IP does not match certificate's altnames: Host: mail.example.kz. is not in the cert's altnames: DNS:srv1.hoster.kz",
      'SMTP: не удалось подключиться к smtp.gmail.com:465: unable to get local issuer certificate',
    ]) {
      const text = explainError(new Error(msg), gmail).hints.join('\n');
      assert.match(text, /сертификат/, msg);
      assert.match(text, /timedatectl/, msg);
      assert.match(text, /ca-certificates/, msg);
    }
  });

  it('SmtpError с кодом 535 от Gmail → пароль приложения; 534 5.7.9 → требуется пароль приложения', () => {
    const e535 = Object.assign(new Error('SMTP: AUTH LOGIN (пароль) → 535 5.7.8 Username and Password not accepted.'), {
      smtpCode: 535,
      command: 'AUTH LOGIN (пароль)',
    });
    assert.match(explainError(e535, gmail).hints.join('\n'), /16 латинских букв/);
    const e534 = Object.assign(new Error('SMTP: AUTH PLAIN → 534 5.7.9 Application-specific password required.'), { smtpCode: 534 });
    assert.match(explainError(e534, gmail).hints.join('\n'), /Gmail требует пароль приложения/);
    const other = explainError(e535, { ...gmail, host: 'mail.hoster.kz', user: 'noreply@example.kz' }).hints.join('\n');
    assert.match(other, /пароль ящика из панели хостинга/, 'не Gmail — без советов про Google');
  });

  it('прочие частые случаи: неверное имя сервера, отказ в соединении, молчание на 465 при STARTTLS', () => {
    assert.match(explainError(new Error('SMTP: не удалось подключиться к smtp.gmial.com:465: getaddrinfo ENOTFOUND smtp.gmial.com'), gmail).hints[0], /SMTP_HOST/);
    assert.match(explainError(new Error('SMTP: не удалось подключиться к 127.0.0.1:465: connect ECONNREFUSED 127.0.0.1:465'), gmail).hints[0], /SMTP_PORT/);
    assert.match(explainError(new Error('SMTP: нет ответа 20 с'), gmail).hints.join('\n'), /SMTP_SECURE/);
  });

  it('redact убирает пароль и его base64, короткие пароли не трогает', () => {
    const line = `x ${PASS} y ${b64(PASS)} z ${b64(`\0${USER}\0${PASS}`)}`;
    const out = redact(line, gmail);
    assert.ok(!out.includes(PASS) && !out.includes(b64(PASS)));
    assert.equal(out, 'x *** y *** z ***');
    assert.equal(redact('abc', { pass: 'ab' }), 'abc');
  });

  it('предупреждения: пробелы в пароле Gmail, MAIL_FROM не от ящика, 465 без TLS', () => {
    const w1 = configWarnings({ ...gmail, pass: 'abcd efgh ijkl mnop' }, PUBLIC_URL).join('\n');
    assert.match(w1, /пробелы/);
    assert.ok(!w1.includes('abcd'), 'сам пароль не цитируется');
    const w2 = configWarnings({ ...gmail, from: 'Baspana Remont Astana <noreply@baspana-remont.duckdns.org>' }, PUBLIC_URL).join('\n');
    assert.match(w2, /MAIL_FROM/);
    const w3 = configWarnings({ ...gmail, secure: false }, PUBLIC_URL).join('\n');
    assert.match(w3, /SMTP_SECURE=1/);
    assert.deepEqual(configWarnings(gmail, PUBLIC_URL), [], 'верные настройки Gmail — без предупреждений');
  });

  it('письмо экранирует данные в HTML', () => {
    const m = buildTestMessage({ lang: 'ru', code: 'ABC123', publicUrl: PUBLIC_URL, smtp: { ...gmail, from: '"<b>x</b>" <a@b.kz>' } });
    assert.ok(!m.html.includes('<b>x</b>'));
    assert.ok(m.html.includes('&lt;b&gt;x&lt;/b&gt;'));
    assert.equal(m.subject, 'Baspana Remont Astana: проверка почты (код ABC123)');
  });
});
