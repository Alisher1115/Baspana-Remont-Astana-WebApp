// Исходящая почта (§8.2): сборка письма (RFC 5322, MIME, RFC 2047), SMTP-клиент (TLS / STARTTLS с проверкой
// сертификата, AUTH, dot-stuffing, таймауты, классы ошибок), createMailer, smtpFromEnv, поведение воркера
// при ошибках (пауза, отложенный повтор, failed) и One-Click-отписка RFC 8058 в форме multipart.
// SMTP-сервер — в процессе (tests/fake-smtp.js), сертификат для TLS создаётся при запуске теста, без openssl.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessage, encodeWords, formatDate, MailError } from '../server/mail/message.js';
import { smtpSend, SmtpError, tlsOptionsFor, tlsRequired, normalizeSmtpPassword, dotStuff } from '../server/mail/smtp.js';
import { createMailer } from '../server/mail/mailer.js';
import { renderDigestEmail } from '../server/mail/digest.js';
import { smtpFromEnv } from '../server/env.js';
import { classifyMailError, RETRY_DELAYS_MS, CONFIG_PAUSE_MS, MAX_ATTEMPTS, STUCK_CLIENT_PAUSES } from '../server/notify/worker.js';
import { start, devLogin, seedUsers, createObject, addEntry, fakeClock } from './helpers.js';
import { startFakeSmtp, selfSignedCert, closedPort, decodeWords, parseMail, mimeParts } from './fake-smtp.js';

const KK = 'Әсем Қайратқызы: ә ғ қ ң ө ұ ү һ і Ә Ғ Қ Ң Ө Ұ Ү Һ І';
const FROM = 'baspana.remont@gmail.com';
const PUBLIC_URL = 'https://baspana-remont.duckdns.org';
const utf8Strict = new TextDecoder('utf-8', { fatal: true });

function assertWire(raw, what = 'письмо') {
  assert.ok(/^[\x00-\x7f]*$/.test(raw), `${what}: только ASCII (без 8BITMIME/SMTPUTF8)`);
  assert.ok(!/\r(?!\n)|(?<!\r)\n/.test(raw), `${what}: только CRLF`);
  for (const line of raw.split('\r\n')) assert.ok(line.length <= 998, `${what}: строка ${line.length} > 998`);
}

/** Строки заголовков с encoded-word — не длиннее 76 символов (RFC 2047 §2). */
function assertEncodedLines(headerLines) {
  for (const line of headerLines) if (/=\?UTF-8\?B\?/i.test(line)) assert.ok(line.length <= 76, `строка заголовка ${line.length} > 76: ${line}`);
}

// ---------------------------------------------------------------------------
describe('сборка письма (RFC 5322, MIME, RFC 2047)', () => {
  it('encoded-words: каждое ≤ 75 символов, строка ≤ 76, UTF-8 не разрывается, текст восстанавливается', () => {
    const samples = [KK, 'Baspana Remont Astana: изменения по объекту «Квартира на Есиле, ул. Кенесары 12, кв. 45»', '😀🏠ңү'.repeat(20), 'a', ''];
    for (const text of samples) {
      for (const offset of [0, 4, 6, 9, 30]) {
        const words = encodeWords(text, offset);
        words.forEach((w, i) => {
          assert.ok(w.length <= 75, `слово ${w.length} > 75`);
          assert.ok((i ? 1 : offset) + w.length <= 76, `строка ${(i ? 1 : offset) + w.length} > 76`);
          const m = /^=\?UTF-8\?B\?([A-Za-z0-9+/=]*)\?=$/.exec(w);
          assert.ok(m, `формат encoded-word: ${w}`);
          assert.doesNotThrow(() => utf8Strict.decode(Buffer.from(m[1], 'base64')), 'каждое слово — целые UTF-8-последовательности');
        });
        assert.equal(decodeWords(words.join('\r\n ').replace(/\r\n /g, ' ')), text);
      }
    }
  });

  it('заголовки: From с именем бренда, To с именем клиента (RFC 2047), Reply-To, Date, Message-ID, MIME-Version; без Bcc', () => {
    const date = new Date(Date.UTC(2026, 11, 18, 6, 5, 4));
    const built = buildMessage({
      from: `Baspana Remont Astana <${FROM}>`,
      to: `"${KK}" <very.long.client.address.for.folding@example.kz>`,
      replyTo: 'office@baspana.kz',
      subject: 'Baspana Remont Astana: «Сарыарқа» нысаны бойынша өзгерістер — тым ұзын тақырып, бірнеше сөзге бөлінеді',
      text: 'Сәлеметсіз бе!',
      html: '<p>Сәлеметсіз бе!</p>',
      headers: { 'Auto-Submitted': 'auto-generated' },
      date,
    });
    assertWire(built.raw);
    const mail = parseMail(built.raw);
    assertEncodedLines(mail.headerLines);
    assert.equal(mail.get('from'), `Baspana Remont Astana <${FROM}>`);
    assert.equal(decodeWords(mail.get('to')), `${KK} <very.long.client.address.for.folding@example.kz>`);
    assert.equal(mail.get('reply-to'), 'office@baspana.kz');
    assert.match(decodeWords(mail.get('subject')), /^Baspana Remont Astana: «Сарыарқа» нысаны .* бөлінеді$/);
    assert.equal(mail.get('date'), 'Fri, 18 Dec 2026 06:05:04 +0000');
    assert.match(mail.get('message-id'), /^<[0-9a-f]{32}@gmail\.com>$/, 'Message-ID с доменом From');
    assert.equal(mail.get('message-id'), built.messageId);
    assert.equal(mail.get('mime-version'), '1.0');
    assert.equal(mail.get('auto-submitted'), 'auto-generated');
    assert.equal(mail.headers.has('bcc'), false);
    assert.equal(mail.headers.has('cc'), false);
    assert.equal(built.from, FROM, 'конверт MAIL FROM = адрес From');
    assert.deepEqual(built.to, ['very.long.client.address.for.folding@example.kz']);
    for (const name of ['from', 'to', 'subject', 'date', 'message-id', 'mime-version', 'content-type']) {
      assert.equal(mail.headers.get(name).length, 1, `${name} — ровно один`);
    }
  });

  it('тела: multipart/alternative (text, затем html), charset UTF-8, base64 по 76 символов, текст с CRLF', () => {
    const built = buildMessage({ from: FROM, to: 'c@example.kz', subject: 'x', text: `Строка 1\nСтрока 2\r\n.точка\n${KK}`, html: `<p>${KK}</p>\n` });
    const mail = parseMail(built.raw);
    assert.match(mail.get('content-type'), /^multipart\/alternative; boundary="[^"]+"$/);
    const parts = mimeParts(mail);
    assert.deepEqual(Object.keys(parts), ['text/plain', 'text/html'], 'сначала текст, затем HTML (предпочтительная — последняя)');
    for (const [type, part] of Object.entries(parts)) {
      assert.equal(part.headers.get('content-type'), `${type}; charset=UTF-8`);
      assert.equal(part.headers.get('content-transfer-encoding'), 'base64');
      for (const line of part.raw.split('\r\n')) assert.ok(line.length <= 76, `строка base64 ${line.length} > 76`);
    }
    assert.equal(parts['text/plain'].text, `Строка 1\r\nСтрока 2\r\n.точка\r\n${KK}`, 'канонический вид MIME: CRLF');
    assert.equal(parts['text/html'].text, `<p>${KK}</p>\r\n`);

    const single = parseMail(buildMessage({ from: FROM, to: 'c@example.kz', subject: 'x', text: 'а\nб' }).raw);
    assert.equal(single.get('content-type'), 'text/plain; charset=UTF-8');
    assert.equal(Buffer.from(single.body.replace(/\s+/g, ''), 'base64').toString('utf8'), 'а\r\nб');
  });

  it('заголовки не подменить и не внедрить: CR/LF → MailError, From/Bcc/Reply-To через headers → MailError, тема сворачивается', () => {
    const base = { from: FROM, to: 'c@example.kz', subject: 'x', text: 'y' };
    assert.throws(() => buildMessage({ ...base, headers: { 'X-Test': 'a\r\nBcc: evil@example.com' } }), MailError);
    for (const name of ['From', 'Bcc', 'Cc', 'Reply-To', 'Sender', 'Return-Path', 'Subject', 'Message-ID', 'Content-Type']) {
      assert.throws(() => buildMessage({ ...base, headers: { [name]: 'evil@example.com' } }), MailError, name);
    }
    const mail = parseMail(buildMessage({ ...base, subject: 'Тема\r\nBcc: evil@example.com' }).raw);
    assert.equal(mail.headers.has('bcc'), false, 'перевод строки в теме не создаёт заголовок');
    assert.equal(decodeWords(mail.get('subject')), 'Тема Bcc: evil@example.com');
    const ascii = buildMessage({ ...base, subject: `Baspana Remont Astana ${'word '.repeat(40)}` });
    assertWire(ascii.raw);
    for (const line of parseMail(ascii.raw).headerLines) assert.ok(line.length <= 78, `ASCII-тема свёрнута: ${line.length}`);
  });

  it('ошибки сборки: плохой получатель — ошибка письма, плохой отправитель — ошибка настройки', () => {
    const rcpt = (() => {
      try {
        buildMessage({ from: FROM, to: 'not an address', subject: 'x', text: 'y' });
      } catch (e) {
        return e;
      }
    })();
    assert.ok(rcpt instanceof MailError);
    assert.equal(rcpt.scope, 'message');
    assert.equal(rcpt.temporary, false);
    assert.equal(classifyMailError(rcpt), 'rejected');
    const sender = (() => {
      try {
        buildMessage({ from: 'Baspana <bad address>', to: 'c@example.kz', subject: 'x', text: 'y' });
      } catch (e) {
        return e;
      }
    })();
    assert.equal(sender.scope, 'global');
    assert.equal(classifyMailError(sender), 'config');
  });

  it('formatDate — RFC 5322; dotStuff — точка в начале строки удваивается, конец «CRLF.CRLF»', () => {
    assert.equal(formatDate(new Date(Date.UTC(2027, 0, 3, 23, 59, 7))), 'Sun, 03 Jan 2027 23:59:07 +0000');
    assert.equal(dotStuff('a\n.b\r\n..c\r\n'), 'a\r\n..b\r\n...c\r\n.\r\n');
  });
});

// ---------------------------------------------------------------------------
describe('SMTP-клиент', () => {
  let pair;
  before(() => {
    pair = selfSignedCert({ dns: ['localhost'], ips: ['127.0.0.1'] });
  });

  async function server(t, opts) {
    const srv = await startFakeSmtp(opts);
    t.after(() => srv.close());
    return srv;
  }

  const raw = (subject = 'Тест') => buildMessage({ from: `Baspana Remont Astana <${FROM}>`, to: 'client@example.kz', subject, text: 'a\n.b\n..c\n.', html: '<p>.</p>' }).raw;

  async function failure(promise) {
    try {
      await promise;
    } catch (e) {
      return e;
    }
    assert.fail('ожидалась ошибка');
  }

  it('локальный сервер без TLS: EHLO с именем сайта, MAIL FROM = From, RCPT, DATA с dot-stuffing, QUIT; ответы приходят по частям', async (t) => {
    const srv = await server(t, { auth: [], splitReplies: true });
    const message = `${raw()}.в начале строки\r\n..две\r\n.\r\nконец\r\n`;
    const r = await smtpSend({ host: srv.host, port: srv.port, ehloName: 'baspana-remont.duckdns.org' }, { from: FROM, to: ['client@example.kz'], raw: message });
    assert.match(r.response, /^250 /);
    const [s] = srv.sessions;
    assert.deepEqual(s.ehlo, ['baspana-remont.duckdns.org']);
    assert.equal(srv.messages[0].mailFrom, FROM);
    assert.deepEqual(srv.messages[0].rcpt, ['client@example.kz']);
    assert.equal(srv.messages[0].data, message, 'после снятия dot-stuffing письмо совпадает байт в байт');
    assert.equal(s.quit, true, 'QUIT');
    assert.deepEqual(
      s.commands.filter((c) => !/^EHLO/.test(c)),
      ['MAIL FROM:<baspana.remont@gmail.com>', 'RCPT TO:<client@example.kz>', 'DATA', 'QUIT'],
      'без BODY=8BITMIME и SMTPUTF8',
    );
  });

  it('EHLO: IP — как address literal, мусор — localhost', async (t) => {
    const srv = await server(t, { auth: [] });
    await smtpSend({ host: srv.host, port: srv.port, ehloName: '203.0.113.7' }, { from: FROM, to: ['c@example.kz'], raw: raw() });
    await smtpSend({ host: srv.host, port: srv.port, ehloName: 'bad name\r\nMAIL FROM:<x@y>' }, { from: FROM, to: ['c@example.kz'], raw: raw() });
    assert.deepEqual(srv.sessions.map((s) => s.ehlo[0]), ['[203.0.113.7]', 'localhost']);
  });

  it('STARTTLS (587): сертификат проверяется, после TLS — снова EHLO, AUTH только внутри TLS', async (t) => {
    const srv = await server(t, { tls: pair, starttls: true, users: { [FROM]: 'abcdefghijklmnop' } });
    await smtpSend(
      { host: srv.host, port: srv.port, secure: false, user: FROM, pass: 'abcdefghijklmnop', ehloName: 'baspana-remont.duckdns.org', tls: { ca: pair.cert, servername: 'localhost' } },
      { from: FROM, to: ['client@example.kz'], raw: raw() },
    );
    const [s] = srv.sessions;
    assert.equal(s.tls, true);
    assert.deepEqual(s.ehlo, ['baspana-remont.duckdns.org', 'baspana-remont.duckdns.org'], 'EHLO до и после STARTTLS (RFC 3207)');
    const iStarttls = s.commands.indexOf('STARTTLS');
    const iAuth = s.commands.findIndex((c) => c.startsWith('AUTH'));
    assert.ok(iStarttls >= 0 && iAuth > iStarttls, 'AUTH — после STARTTLS');
    assert.equal(s.authUser, FROM);
    assert.equal(srv.messages.length, 1);
  });

  it('STARTTLS: недоверенный сертификат или чужое имя → постоянная общая ошибка, пароль не отправлен', async (t) => {
    const srv = await server(t, { tls: pair, starttls: true, users: { [FROM]: 'secret-password' } });
    const untrusted = await failure(
      smtpSend({ host: srv.host, port: srv.port, user: FROM, pass: 'secret-password', tls: { servername: 'localhost' } }, { from: FROM, to: ['c@example.kz'], raw: raw() }),
    );
    assert.ok(untrusted instanceof SmtpError);
    assert.equal(untrusted.stage, 'starttls');
    assert.equal(untrusted.temporary, false);
    assert.equal(untrusted.scope, 'global');
    assert.match(untrusted.message, /certificate/i);
    const wrongName = await failure(
      smtpSend(
        { host: srv.host, port: srv.port, user: FROM, pass: 'secret-password', tls: { ca: pair.cert, servername: 'smtp.example.com' } },
        { from: FROM, to: ['c@example.kz'], raw: raw() },
      ),
    );
    assert.equal(wrongName.temporary, false);
    assert.match(wrongName.message, /smtp\.example\.com|altname|does not match/i);
    for (const s of srv.sessions) assert.equal(s.authPayloads.length, 0, 'пароль серверу не ушёл');
    assert.equal(srv.messages.length, 0);
  });

  it('TLS сразу (465): работает с проверкой сертификата; без доверия к нему — отказ', async (t) => {
    const srv = await server(t, { tls: pair, implicitTls: true, users: { u: 'p' } });
    await smtpSend({ host: srv.host, port: srv.port, secure: true, user: 'u', pass: 'p', tls: { ca: pair.cert } }, { from: FROM, to: ['c@example.kz'], raw: raw() });
    assert.equal(srv.sessions[0].tls, true);
    assert.equal(srv.sessions[0].ehlo.length, 1);
    assert.equal(srv.messages.length, 1);
    const e = await failure(smtpSend({ host: srv.host, port: srv.port, secure: true, user: 'u', pass: 'p' }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.equal(e.stage, 'tls');
    assert.equal(e.temporary, false);
    assert.equal(srv.messages.length, 1);
  });

  it('SMTP_SECURE=1 на порту без TLS → понятная ошибка настройки', async (t) => {
    const srv = await server(t, { auth: [] });
    const e = await failure(smtpSend({ host: srv.host, port: srv.port, secure: true, timeoutMs: 2000 }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.equal(e.temporary, false);
    assert.match(e.message, /SMTP_SECURE=0/);
  });

  it('tlsOptionsFor: проверка сертификата включена, имя — SMTP_HOST, TLS ≥ 1.2; для IP — без SNI', () => {
    const o = tlsOptionsFor('smtp.gmail.com');
    assert.equal(o.rejectUnauthorized, true);
    assert.equal(o.servername, 'smtp.gmail.com');
    assert.equal(o.host, 'smtp.gmail.com');
    assert.equal(o.minVersion, 'TLSv1.2');
    assert.equal(tlsOptionsFor('203.0.113.7').servername, undefined);
    assert.equal(tlsRequired('smtp.gmail.com'), true, 'внешний сервер — только с TLS');
    assert.equal(tlsRequired('127.0.0.1'), false);
    assert.equal(tlsRequired('localhost'), false);
    assert.equal(tlsRequired('127.0.0.1', { requireTls: true }), true);
  });

  it('сервер без STARTTLS, а TLS обязателен → отказ до AUTH и MAIL FROM', async (t) => {
    const srv = await server(t, { users: { u: 'p' } });
    const e = await failure(smtpSend({ host: srv.host, port: srv.port, user: 'u', pass: 'p', requireTls: true }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.equal(e.temporary, false);
    assert.equal(e.scope, 'global');
    assert.match(e.message, /STARTTLS/);
    assert.deepEqual(srv.sessions[0].commands.filter((c) => !/^EHLO/.test(c)), [], 'ни AUTH, ни MAIL FROM');
  });

  it('данные сразу после «220 Ready» (внедрение команд до TLS) → ошибка без рукопожатия и AUTH', async (t) => {
    const srv = await server(t, { tls: pair, starttls: true, injectAfterStarttls: '250 injected', users: { u: 'p' } });
    const e = await failure(smtpSend({ host: srv.host, port: srv.port, user: 'u', pass: 'p', tls: { ca: pair.cert, servername: 'localhost' } }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.match(e.message, /перед STARTTLS/);
    assert.equal(srv.sessions[0].tls, false);
    assert.equal(srv.sessions[0].authPayloads.length, 0);
  });

  it('AUTH: PLAIN, если объявлен; LOGIN — если объявлен только он (и в старой форме «AUTH=»)', async (t) => {
    const users = { 'user@gmail.com': 'pässwörd' };
    const send = (srv) => smtpSend({ host: srv.host, port: srv.port, user: 'user@gmail.com', pass: 'pässwörd' }, { from: FROM, to: ['c@example.kz'], raw: raw() });
    const plain = await server(t, { auth: ['LOGIN', 'PLAIN'], users });
    await send(plain);
    assert.equal(plain.sessions[0].mechanism, 'PLAIN');
    const login = await server(t, { auth: ['LOGIN'], users });
    await send(login);
    assert.equal(login.sessions[0].mechanism, 'LOGIN');
    assert.equal(login.sessions[0].authPayloads[0].pass, 'pässwörd', 'пароль в UTF-8');
    const old = await server(t, { auth: ['LOGIN'], authStyle: 'old', users });
    await send(old);
    assert.equal(old.sessions[0].mechanism, 'LOGIN');
  });

  it('PLAIN → LOGIN только если сервер не знает PLAIN (504); неверный пароль (535) — без второй попытки входа', async (t) => {
    const users = { u: 'right' };
    const fallback = await server(t, { auth: ['PLAIN', 'LOGIN'], users, reply: { auth: (line) => (/^AUTH PLAIN/.test(line) ? '504 5.5.4 Mechanism not available' : undefined) } });
    await smtpSend({ host: fallback.host, port: fallback.port, user: 'u', pass: 'right' }, { from: FROM, to: ['c@example.kz'], raw: raw() });
    assert.equal(fallback.sessions[0].mechanism, 'LOGIN');

    const bad = await server(t, { auth: ['PLAIN', 'LOGIN'], users });
    const e = await failure(smtpSend({ host: bad.host, port: bad.port, user: 'u', pass: 'wrong-password' }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.equal(e.smtpCode, 535);
    assert.equal(e.stage, 'auth');
    assert.equal(e.temporary, false);
    assert.equal(e.scope, 'global');
    assert.equal(bad.sessions[0].authPayloads.length, 1, 'одна попытка входа');
    assert.equal(bad.sessions[0].commands.filter((c) => /^AUTH/.test(c)).length, 1);
  });

  it('пароль приложения Google «abcd efgh ijkl mnop» уходит без пробелов; другие пароли — как есть', async (t) => {
    assert.equal(normalizeSmtpPassword('abcd efgh ijkl mnop'), 'abcdefghijklmnop');
    assert.equal(normalizeSmtpPassword(' abcd efgh ijkl mnop\n'), 'abcdefghijklmnop', 'неразрывные пробелы и перевод строки');
    assert.equal(normalizeSmtpPassword('abcdefghijklmnop\r\n'), 'abcdefghijklmnop');
    assert.equal(normalizeSmtpPassword('my secret password'), 'my secret password', 'обычная фраза-пароль не трогается');
    assert.equal(normalizeSmtpPassword(' P@ss word 1 '), ' P@ss word 1 ');
    assert.equal(normalizeSmtpPassword('abcd efgh ijkl mno1'), 'abcd efgh ijkl mno1');
    const srv = await server(t, { users: { [FROM]: 'abcdefghijklmnop' } });
    await smtpSend({ host: srv.host, port: srv.port, user: FROM, pass: 'abcd efgh ijkl mnop' }, { from: FROM, to: ['c@example.kz'], raw: raw() });
    assert.equal(srv.sessions[0].authUser, FROM);
  });

  it('пароль и AUTH-токен не попадают в текст ошибки, даже если сервер повторил команду', async (t) => {
    const pass = 'Sup3r-Secret-Pass';
    const token = Buffer.from(`\0u\0${pass}`).toString('base64');
    const srv = await server(t, { echoAuth: true, greeting: '220 smtp.gmail.com ESMTP x - gsmtp' });
    const e = await failure(smtpSend({ host: srv.host, port: srv.port, user: 'u', pass }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.ok(srv.sessions[0].commands.some((c) => c.includes(token)), 'сервер получил токен и повторил его');
    for (const text of [e.message, e.response, e.stack, JSON.stringify(e)]) {
      assert.ok(!String(text).includes(pass), 'нет пароля');
      assert.ok(!String(text).includes(token), 'нет AUTH-токена');
      assert.ok(!String(text).includes(token.slice(0, 20)), 'нет и куска токена');
    }
    assert.match(e.message, /пароль приложения/, 'подсказка для Gmail');

    // сервер повторил сам пароль (не base64) — тоже скрыт
    const plainEcho = await server(t, { reply: { auth: () => `535 5.7.8 bad password ${pass}` } });
    const e2 = await failure(smtpSend({ host: plainEcho.host, port: plainEcho.port, user: 'u', pass }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.match(e2.message, /535 5\.7\.8 bad password \*\*\*/);
    assert.ok(!e2.message.includes(pass) && !String(e2.response).includes(pass));

    // эхо команды обрезано (так делают некоторые серверы) — кусок токена тоже скрыт
    const cut = await server(t, { reply: { auth: (line) => `535 5.7.8 bad command: ${line.slice(0, 'AUTH PLAIN '.length + 24)}` } });
    const e3 = await failure(smtpSend({ host: cut.host, port: cut.port, user: 'u', pass }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.ok(cut.sessions[0].commands.includes(`AUTH PLAIN ${token}`) && token.length > 24, 'эхо действительно обрезано');
    assert.ok(!e3.message.includes(token.slice(0, 16)), e3.message);
  });

  it('классы ошибок: 4xx — временные, 5xx — постоянные; RCPT/DATA — ошибка письма, остальное, 421 и лимит отправки — общие', async (t) => {
    const cases = [
      { reply: { mail: () => '421 4.7.0 Try again later, closing connection' }, stage: 'mail', temporary: true, scope: 'global' },
      { reply: { mail: () => '553 5.7.1 Sender address rejected: not owned by user' }, stage: 'mail', temporary: false, scope: 'global', hint: /MAIL_FROM/ },
      { reply: { mail: () => '530 5.7.0 Authentication Required' }, stage: 'mail', temporary: false, scope: 'global', hint: /SMTP_USER/ },
      { reply: { rcpt: () => '550 5.1.1 The email account that you tried to reach does not exist' }, stage: 'rcpt', temporary: false, scope: 'message' },
      { reply: { rcpt: () => '450 4.2.1 The user you are trying to contact is receiving mail too quickly' }, stage: 'rcpt', temporary: true, scope: 'message' },
      { reply: { rcpt: () => '421 4.7.0 Temporary System Problem' }, stage: 'rcpt', temporary: true, scope: 'global' },
      { reply: { dataEnd: () => '421 4.7.0 Temporary System Problem.  Try again later (10). - gsmtp' }, stage: 'data', temporary: true, scope: 'global' },
      // переполнен ящик получателя — отказ одному письму, а не лимит отправителя (хотя в ответе есть «quota»)
      { reply: { rcpt: () => '552 5.2.2 <c@example.kz>: Recipient address rejected: Quota exceeded (mailbox for user is full)' }, stage: 'rcpt', temporary: false, scope: 'message' },
      { reply: { rcpt: () => '452 4.2.2 The email account that you tried to reach is over quota' }, stage: 'rcpt', temporary: true, scope: 'message' },
      { reply: { dataEnd: () => '552 Mailbox quota exceeded' }, stage: 'data', temporary: false, scope: 'message' },
      { reply: { data: () => '554 5.5.1 No valid recipients' }, stage: 'data', temporary: false, scope: 'message' },
      { reply: { dataEnd: () => '554 5.7.0 Message rejected as spam' }, stage: 'data', temporary: false, scope: 'message' },
      { reply: { dataEnd: () => '451 4.3.0 Temporary server error' }, stage: 'data', temporary: true, scope: 'message' },
      { reply: { dataEnd: () => '550 5.4.5 Daily user sending limit exceeded' }, stage: 'data', temporary: true, scope: 'global' },
      { reply: { mail: () => '550 5.4.5 Daily user sending quota exceeded. - gsmtp' }, stage: 'mail', temporary: true, scope: 'global', hint: /лимит отправки/, noHint: /MAIL_FROM/ },
      { reply: { rcpt: () => '550 Domain example.kz has exceeded the max emails per hour (100/100 (100%)) allowed' }, stage: 'rcpt', temporary: true, scope: 'global' },
      { greeting: '554 5.7.1 No SMTP service here', stage: 'greeting', temporary: false, scope: 'global' },
    ];
    for (const c of cases) {
      const srv = await server(t, { auth: [], reply: c.reply, ...(c.greeting ? { greeting: c.greeting } : {}) });
      const e = await failure(smtpSend({ host: srv.host, port: srv.port }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
      const what = JSON.stringify(c.reply ? Object.keys(c.reply) : c.greeting);
      assert.ok(e instanceof SmtpError, what);
      assert.equal(e.stage, c.stage, `${what}: stage`);
      assert.equal(e.temporary, c.temporary, `${what}: temporary`);
      assert.equal(e.scope, c.scope, `${what}: scope`);
      if (c.hint) assert.match(e.message, c.hint, `${what}: подсказка`);
      if (c.noHint) assert.doesNotMatch(e.message, c.noHint, `${what}: лишняя подсказка`);
      assert.equal(srv.messages.length, 0);
    }
  });

  it('сбои сети: отказ в соединении и молчащий сервер (до точки в конце DATA) → временная общая ошибка; без ответа на точку — ошибка письма', async (t) => {
    const refused = await failure(smtpSend({ host: '127.0.0.1', port: await closedPort(), timeoutMs: 2000 }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.equal(refused.temporary, true);
    assert.equal(refused.scope, 'global');
    assert.equal(classifyMailError(refused), 'outage');

    const silent = await server(t, { greeting: null });
    let started = Date.now();
    const e1 = await failure(smtpSend({ host: silent.host, port: silent.port, timeoutMs: 200 }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.ok(Date.now() - started < 2000, 'таймаут сработал');
    assert.match(e1.message, /нет ответа 0\.2 с/);
    assert.equal(e1.stage, 'greeting');
    assert.equal(e1.temporary, true);

    // молчание на RCPT (до точки в конце DATA) — беда соединения, а не письма: общая пауза, попытки не тратятся
    const rcptHang = await server(t, { auth: [], silent: { rcpt: true } });
    const e0 = await failure(smtpSend({ host: rcptHang.host, port: rcptHang.port, timeoutMs: 150 }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.equal(e0.stage, 'rcpt');
    assert.equal(classifyMailError(e0), 'outage');

    const hang = await server(t, { auth: [], silent: { dataEnd: true } });
    started = Date.now();
    const e2 = await failure(smtpSend({ host: hang.host, port: hang.port, timeoutMs: 150 }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.ok(Date.now() - started < 3000);
    assert.equal(e2.stage, 'data');
    assert.equal(e2.temporary, true);
    assert.equal(classifyMailError(e2), 'deferred', 'письмо могло не дойти — повторим позже');
  });

  it('EHLO не понят (502) → HELO; на 421 HELO не пробуем', async (t) => {
    const helo = await server(t, { auth: [], reply: { ehlo: () => '502 5.5.2 Command not recognized' } });
    await smtpSend({ host: helo.host, port: helo.port, ehloName: 'baspana-remont.duckdns.org' }, { from: FROM, to: ['c@example.kz'], raw: raw() });
    assert.deepEqual(helo.sessions[0].ehlo, ['HELO baspana-remont.duckdns.org']);
    const busy = await server(t, { auth: [], reply: { ehlo: () => '421 4.3.2 Service shutting down' } });
    const e = await failure(smtpSend({ host: busy.host, port: busy.port }, { from: FROM, to: ['c@example.kz'], raw: raw() }));
    assert.equal(e.smtpCode, 421);
    assert.equal(e.temporary, true);
    assert.ok(!busy.sessions[0].commands.some((c) => /^HELO/.test(c)));
  });

  it('нет ответа на QUIT — письмо уже принято, ошибки нет', async (t) => {
    const srv = await server(t, { auth: [], silent: { quit: true } });
    const r = await smtpSend({ host: srv.host, port: srv.port, timeoutMs: 300 }, { from: FROM, to: ['c@example.kz'], raw: raw() });
    assert.match(r.response, /^250 /);
    assert.equal(srv.messages.length, 1);
  });
});

// ---------------------------------------------------------------------------
describe('createMailer и smtpFromEnv', () => {
  it('From — «Baspana Remont Astana <MAIL_FROM>», конверт — тот же адрес, EHLO — хост PUBLIC_URL, Reply-To из настроек', async (t) => {
    const srv = await startFakeSmtp({ users: { [FROM]: 'abcdefghijklmnop' } });
    t.after(() => srv.close());
    const mailer = createMailer({
      smtp: { host: srv.host, port: srv.port, secure: false, user: FROM, pass: 'abcd efgh ijkl mnop', from: FROM, replyTo: 'office@baspana.kz' },
      publicUrl: PUBLIC_URL,
    });
    assert.equal(mailer.mode, 'smtp');
    assert.equal(mailer.from, `Baspana Remont Astana <${FROM}>`);
    assert.equal(mailer.senderEmail, FROM, 'адрес From без имени — для подсказки «добавьте в контакты»');
    assert.deepEqual(mailer.warnings, []);
    const info = await mailer.send({ to: '"Айгерим" <aigerim@example.kz>', subject: 'Тема', text: 'Текст', html: '<p>Текст</p>' });
    assert.match(info.response, /^250 /);
    const [msg] = srv.messages;
    assert.equal(msg.mailFrom, FROM);
    assert.deepEqual(msg.rcpt, ['aigerim@example.kz']);
    assert.deepEqual(srv.sessions[0].ehlo, ['baspana-remont.duckdns.org']);
    const mail = parseMail(msg.data);
    assert.equal(mail.get('from'), `Baspana Remont Astana <${FROM}>`);
    assert.equal(mail.get('reply-to'), 'office@baspana.kz');
    assert.equal(decodeWords(mail.get('to')), 'Айгерим <aigerim@example.kz>');
    assert.equal(mail.get('message-id'), info.messageId);
  });

  it('предупреждение: Gmail, а MAIL_FROM не совпадает с SMTP_USER; неверный MAIL_FROM — ошибка настройки', () => {
    const mailer = createMailer({ smtp: { host: 'smtp.gmail.com', user: FROM, pass: 'x', from: 'noreply@baspana-remont.duckdns.org' }, publicUrl: PUBLIC_URL });
    assert.equal(mailer.warnings.length, 1);
    assert.match(mailer.warnings[0], /не совпадает с SMTP_USER/);
    assert.throws(
      () => createMailer({ smtp: { host: 'smtp.gmail.com', from: 'Baspana <not an address>' }, publicUrl: PUBLIC_URL }),
      (e) => e instanceof MailError && e.scope === 'global' && classifyMailError(e) === 'config',
    );
  });

  it('smtpFromEnv: порт по SMTP_SECURE, отправитель по умолчанию — SMTP_USER с именем бренда, MAIL_REPLY_TO', () => {
    const gmail465 = smtpFromEnv({ SMTP_HOST: 'smtp.gmail.com', SMTP_USER: ` ${FROM} `, SMTP_PASS: 'abcd efgh ijkl mnop' }, PUBLIC_URL);
    assert.deepEqual(
      { port: gmail465.port, secure: gmail465.secure, user: gmail465.user, from: gmail465.from, replyTo: gmail465.replyTo },
      { port: 465, secure: true, user: FROM, from: `Baspana Remont Astana <${FROM}>`, replyTo: undefined },
    );
    assert.equal(gmail465.pass, 'abcd efgh ijkl mnop', 'пароль из env не меняется (пробелы убирает SMTP-клиент)');
    const starttls = smtpFromEnv({ SMTP_HOST: 'smtp.gmail.com', SMTP_SECURE: '0', MAIL_FROM: FROM, MAIL_REPLY_TO: 'office@baspana.kz' }, PUBLIC_URL);
    assert.equal(starttls.port, 587, 'SMTP_SECURE=0 без SMTP_PORT → 587');
    assert.equal(starttls.secure, false);
    assert.equal(starttls.from, `Baspana Remont Astana <${FROM}>`, 'голый MAIL_FROM получает имя');
    assert.equal(starttls.replyTo, 'office@baspana.kz');
    const by587 = smtpFromEnv({ SMTP_HOST: 'mail.example.kz', SMTP_PORT: '587', SMTP_USER: 'login-not-email', MAIL_FROM: 'Офис <office@example.kz>' }, PUBLIC_URL);
    assert.equal(by587.secure, false);
    assert.equal(by587.from, 'Офис <office@example.kz>', 'MAIL_FROM с именем — как есть');
    assert.equal(smtpFromEnv({ SMTP_HOST: 'mail.example.kz', SMTP_USER: 'login' }, PUBLIC_URL).from, 'Baspana Remont Astana <noreply@baspana-remont.duckdns.org>');
    assert.equal(smtpFromEnv({ SMTP_HOST: '' }, PUBLIC_URL), undefined);
  });
});

// ---------------------------------------------------------------------------
describe('воркер: ошибки отправки (§8.2)', () => {
  /** Приложение с часами, mailer по сценарию и журналом. */
  async function setup(t, opts = {}) {
    const clock = fakeClock();
    const logs = [];
    const logger = {
      ...console,
      error: (...a) => logs.push(['error', a.join(' ')]),
      warn: (...a) => logs.push(['warn', a.join(' ')]),
      info: (...a) => logs.push(['info', a.join(' ')]),
      log: (...a) => logs.push(['log', a.join(' ')]),
    };
    const mailer = {
      sent: [],
      calls: 0,
      fail: null, // ошибка или (msg) => ошибка | null
      async send(msg) {
        this.calls += 1;
        const err = typeof this.fail === 'function' ? this.fail(msg) : this.fail;
        if (err) throw err;
        this.sent.push(msg);
      },
    };
    const ctx = await start({ devLogin: true, publicUrl: PUBLIC_URL, now: clock.now, logger, ...(opts.smtp ? { smtp: opts.smtp } : { mailer }) });
    t.after(ctx.close);
    const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'azina@example.com' });
    const cookie = await devLogin(ctx, admin.id);
    let n = 0;
    return {
      ctx,
      clock,
      logs,
      mailer,
      notifyLogs: () => logs.filter(([, m]) => m.includes('[уведомления]')),
      async clientWithEvent(over = {}) {
        n += 1;
        const c = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: `c${n}@example.kz`, ...over });
        const o = await createObject(ctx, cookie, { title: `Квартира ${n}`, clientId: c.id });
        await addEntry(ctx, cookie, o.id, { kind: 'income', amount: 500_000, date: '2026-12-18', description: 'Аванс' });
        return c;
      },
      events: (c) =>
        ctx.db
          .prepare('SELECT status, attempts FROM notification_events WHERE client_id = ? ORDER BY id')
          .all(c.id)
          .map((r) => ({ status: r.status, attempts: Number(r.attempts) })),
      run: () => ctx.app.runNotifications(),
    };
  }

  const authError = () => new SmtpError('SMTP: AUTH PLAIN → 535 5.7.8 Username and Password not accepted', { reply: { code: 535, text: '535 5.7.8' }, stage: 'auth' });

  it('неверный пароль (535): пауза 60 мин, attempts не растут, другие клиенты в этом проходе не пробуются, одна строка в журнале', async (t) => {
    const e = await setup(t);
    const a = await e.clientWithEvent();
    const b = await e.clientWithEvent();
    e.clock.advance(10);
    e.mailer.fail = authError();
    assert.deepEqual(await e.run(), { sent: 0, skipped: 0, failed: 0 });
    assert.equal(e.mailer.calls, 1, 'после ошибки входа второму клиенту не пишем');
    for (const c of [a, b]) assert.deepEqual(e.events(c), [{ status: 'pending', attempts: 0 }], 'письма ждут, попытки не тратятся');
    const logged = e.notifyLogs();
    assert.equal(logged.length, 1);
    assert.equal(logged[0][0], 'error');
    assert.match(logged[0][1], /проверьте настройки почты.*535.*60 мин/);

    const pauseMinutes = CONFIG_PAUSE_MS / 60_000;
    for (let m = 0; m < pauseMinutes - 1; m += 1) {
      e.clock.advance(1);
      await e.run();
    }
    assert.equal(e.mailer.calls, 1, 'пока пауза — сервер не трогаем (Gmail блокирует вход после серии неудач)');
    assert.equal(e.notifyLogs().length, 1, 'журнал не засоряется');

    e.clock.advance(1);
    await e.run();
    assert.equal(e.mailer.calls, 2, 'через 60 мин — новая попытка');
    assert.equal(e.notifyLogs().length, 2, 'повторная ошибка через час — снова в журнал');

    e.mailer.fail = null;
    e.clock.advance(60);
    const r = await e.run();
    assert.equal(r.sent, 2, 'после исправления уходят все письма');
    for (const c of [a, b]) assert.deepEqual(e.events(c), [{ status: 'sent', attempts: 0 }]);
    assert.ok(e.notifyLogs().some(([lvl, m]) => lvl === 'info' && /снова работает/.test(m)));
  });

  it('сервер недоступен: пауза 1, 2, 4 … 30 мин, письма не теряются и уходят после восстановления', async (t) => {
    const e = await setup(t);
    const c = await e.clientWithEvent();
    e.clock.advance(10);
    e.mailer.fail = new SmtpError('SMTP: не удалось подключиться к smtp.gmail.com:465: connect ETIMEDOUT');
    const waits = [];
    let last = e.mailer.calls;
    for (let minute = 0; minute < 200; minute += 1) {
      await e.run();
      if (e.mailer.calls !== last) {
        waits.push(minute);
        last = e.mailer.calls;
      }
      e.clock.advance(1);
    }
    const gaps = waits.slice(1).map((m, i) => m - waits[i]);
    assert.deepEqual(gaps.slice(0, 6), [1, 2, 4, 8, 16, 30], `паузы между попытками: ${gaps}`);
    assert.ok(gaps.slice(6).every((g) => g === 30), 'не больше 30 минут');
    assert.deepEqual(e.events(c), [{ status: 'pending', attempts: 0 }], 'событие не ушло в failed');
    assert.ok(e.notifyLogs().length <= 4, `в журнале немного строк: ${e.notifyLogs().length}`);
    assert.ok(e.notifyLogs().every(([lvl]) => lvl === 'warn'));

    e.mailer.fail = null;
    e.clock.advance(30);
    assert.equal((await e.run()).sent, 1);
    assert.deepEqual(e.events(c), [{ status: 'sent', attempts: 0 }]);
  });

  it('адрес клиента отклонён (550 на RCPT): сразу failed, без повторов; остальным клиентам письма уходят', async (t) => {
    const e = await setup(t);
    const bad = await e.clientWithEvent({ email: 'no-such-user@example.kz' });
    const good = await e.clientWithEvent();
    e.clock.advance(10);
    e.mailer.fail = (msg) =>
      String(msg.to).includes('no-such-user')
        ? new SmtpError('SMTP: RCPT TO → 550 5.1.1 does not exist', { reply: { code: 550, text: '550 5.1.1' }, stage: 'rcpt' })
        : null;
    const r = await e.run();
    assert.deepEqual(r, { sent: 1, skipped: 0, failed: 1 });
    assert.deepEqual(e.events(bad), [{ status: 'failed', attempts: 1 }]);
    assert.deepEqual(e.events(good), [{ status: 'sent', attempts: 0 }]);
    e.clock.advance(600);
    await e.run();
    assert.equal(e.mailer.calls, 2, 'отклонённое письмо не повторяется');
    assert.ok(e.notifyLogs().some(([lvl, m]) => lvl === 'error' && /повторять не будем/.test(m)));
  });

  it('ящик клиента переполнен (552 5.2.2 Quota exceeded / 452 4.2.2 на RCPT): ошибка только его письма, остальным письма уходят', async (t) => {
    const full = 'full@example.kz';
    const busy = 'busy@example.kz';
    const srv = await startFakeSmtp({
      auth: [],
      reply: {
        rcpt: (addr) =>
          addr === full
            ? `552 5.2.2 <${full}>: Recipient address rejected: Quota exceeded (mailbox for user is full)`
            : addr === busy
              ? '452 4.2.2 The email account that you tried to reach is over quota'
              : undefined,
      },
    });
    t.after(() => srv.close());
    const e = await setup(t, { smtp: { host: srv.host, port: srv.port, secure: false, from: `Baspana Remont Astana <${FROM}>` } });
    const a = await e.clientWithEvent({ email: full });
    const b = await e.clientWithEvent({ email: busy });
    const c = await e.clientWithEvent();
    e.clock.advance(10);
    assert.deepEqual(await e.run(), { sent: 1, skipped: 0, failed: 1 }, 'проход не останавливается на переполненном ящике');
    assert.deepEqual(e.events(a), [{ status: 'failed', attempts: 1 }], '552 — постоянный отказ этому письму');
    assert.deepEqual(e.events(b), [{ status: 'pending', attempts: 1 }], '452 — повтор этому письму позже');
    assert.deepEqual(e.events(c), [{ status: 'sent', attempts: 0 }], 'клиент за ним получил письмо');
    assert.deepEqual(srv.messages.map((m) => m.rcpt), [['c3@example.kz']]);
    assert.ok(!e.notifyLogs().some(([, m]) => /недоступен|не принимает письма/.test(m)), 'это не сбой почты целиком');
  });

  it('лимит отправки Gmail (550 5.4.5 на MAIL FROM): пауза, попытки не тратятся, подсказка — про лимит, а не про MAIL_FROM', async (t) => {
    let limited = true;
    const srv = await startFakeSmtp({ auth: [], reply: { mail: () => (limited ? '550 5.4.5 Daily user sending limit exceeded. - gsmtp' : undefined) } });
    t.after(() => srv.close());
    const e = await setup(t, { smtp: { host: srv.host, port: srv.port, secure: false, from: `Baspana Remont Astana <${FROM}>` } });
    const a = await e.clientWithEvent();
    const b = await e.clientWithEvent();
    e.clock.advance(10);
    for (let m = 0; m < 6 * 60; m += 1) {
      await e.run();
      e.clock.advance(1);
    }
    for (const c of [a, b]) assert.deepEqual(e.events(c), [{ status: 'pending', attempts: 0 }]);
    const logged = e.notifyLogs();
    assert.ok(logged.length >= 1 && logged.every(([lvl]) => lvl === 'warn'), JSON.stringify(logged));
    assert.match(logged[0][1], /временно не принимает письма.*5\.4\.5.*лимит отправки/);
    assert.ok(!logged.some(([, m]) => /MAIL_FROM/.test(m)), 'нет ложной подсказки про MAIL_FROM');
    limited = false;
    e.clock.advance(30);
    assert.equal((await e.run()).sent, 2);
  });

  it('421 на точке в конце DATA (сбой Gmail) 10 часов: пауза всей рассылки, попытки не тратятся, потом уходят все письма', async (t) => {
    let down = true;
    const srv = await startFakeSmtp({ auth: [], reply: { dataEnd: () => (down ? '421 4.7.0 Temporary System Problem.  Try again later (10). - gsmtp' : undefined) } });
    t.after(() => srv.close());
    const e = await setup(t, { smtp: { host: srv.host, port: srv.port, secure: false, from: `Baspana Remont Astana <${FROM}>` } });
    const clients = [await e.clientWithEvent(), await e.clientWithEvent(), await e.clientWithEvent()];
    e.clock.advance(10);
    for (let m = 0; m < 10 * 60; m += 1) {
      await e.run();
      e.clock.advance(1);
    }
    for (const c of clients) assert.deepEqual(e.events(c), [{ status: 'pending', attempts: 0 }], 'ни одно письмо не потеряно');
    down = false;
    for (let m = 0; m <= 30; m += 1) {
      await e.run();
      e.clock.advance(1);
    }
    for (const c of clients) assert.deepEqual(e.events(c), [{ status: 'sent', attempts: 0 }]);
    assert.equal(srv.messages.length, 3);
  });

  it(`письмо одного клиента раз за разом даёт «общую» ошибку: после ${STUCK_CLIENT_PAUSES} пауз оно идёт последним, остальным письма уходят; при настоящем сбое попытки не тратятся`, async (t) => {
    const e = await setup(t);
    const a = await e.clientWithEvent({ email: 'stuck@example.kz' });
    const b = await e.clientWithEvent();
    const c = await e.clientWithEvent();
    e.clock.advance(10);
    const outage = () => new SmtpError('SMTP: не удалось подключиться к smtp.gmail.com:465: connect ETIMEDOUT');

    // 1) почта недоступна для всех 3 часа — никто не тратит попытки
    e.mailer.fail = outage;
    for (let m = 0; m < 3 * 60; m += 1) {
      await e.run();
      e.clock.advance(1);
    }
    for (const x of [a, b, c]) assert.deepEqual(e.events(x), [{ status: 'pending', attempts: 0 }], 'общий сбой не тратит попытки');

    // 2) почта работает, а письмо клиенту A (первому в очереди) по-прежнему даёт «общую» ошибку
    e.mailer.fail = (msg) => (String(msg.to).includes('stuck@') ? outage() : null);
    let minutes = 0;
    while (e.mailer.sent.length < 2 && minutes < 3 * 60) {
      await e.run();
      e.clock.advance(1);
      minutes += 1;
    }
    for (const x of [b, c]) assert.deepEqual(e.events(x), [{ status: 'sent', attempts: 0 }], 'очередь за A не стоит');
    assert.ok(minutes <= (STUCK_CLIENT_PAUSES + 1) * 30, `остальные получили письма через ${minutes} мин`);
    assert.deepEqual(e.events(a), [{ status: 'pending', attempts: 1 }], 'для A — временная ошибка письма');
    assert.ok(e.notifyLogs().some(([lvl, m]) => lvl === 'warn' && /клиенту #\d+ отложено/.test(m)));
  });

  it('временный отказ письму (451 на DATA): повтор через 5, 30, 120, 360 мин; после 5 неудач — failed', async (t) => {
    const e = await setup(t);
    const c = await e.clientWithEvent();
    e.clock.advance(10);
    e.mailer.fail = new SmtpError('SMTP: конец DATA → 451 4.3.0 Temporary server error', { reply: { code: 451, text: '451 4.3.0' }, stage: 'data' });
    await e.run();
    assert.deepEqual(e.events(c), [{ status: 'pending', attempts: 1 }]);
    for (const [i, wait] of RETRY_DELAYS_MS.entries()) {
      const minutes = wait / 60_000;
      e.clock.advance(minutes - 1);
      await e.run();
      assert.equal(e.mailer.calls, i + 1, `раньше чем через ${minutes} мин не повторяем`);
      e.clock.advance(1);
      await e.run();
      assert.equal(e.mailer.calls, i + 2, `через ${minutes} мин — повтор`);
    }
    assert.deepEqual(e.events(c), [{ status: 'failed', attempts: MAX_ATTEMPTS }]);
  });

  it('сводка через SMTP: To с именем клиента (kk), From бренда, Auto-Submitted, List-Unsubscribe(-Post), Content-Language; One-Click multipart', async (t) => {
    const srv = await startFakeSmtp({ users: { [FROM]: 'abcdefghijklmnop' } });
    t.after(() => srv.close());
    const e = await setup(t, { smtp: { host: srv.host, port: srv.port, secure: false, user: FROM, pass: 'abcdefghijklmnop', from: `Baspana Remont Astana <${FROM}>` } });
    const c = await e.clientWithEvent({ name: 'Әсем Қайратқызы', email: 'asem@example.kz', lang: 'kk' });
    e.clock.advance(10);
    assert.equal((await e.run()).sent, 1);
    const [msg] = srv.messages;
    assert.equal(msg.mailFrom, FROM);
    assert.deepEqual(msg.rcpt, ['asem@example.kz']);
    assert.deepEqual(srv.sessions[0].ehlo, ['baspana-remont.duckdns.org'], 'EHLO — хост PUBLIC_URL');
    assertWire(msg.data, 'сводка');
    const mail = parseMail(msg.data);
    assertEncodedLines(mail.headerLines);
    assert.equal(mail.get('from'), `Baspana Remont Astana <${FROM}>`);
    assert.equal(decodeWords(mail.get('to')), 'Әсем Қайратқызы <asem@example.kz>');
    assert.equal(decodeWords(mail.get('subject')), 'Baspana Remont Astana: «Квартира 1» нысаны бойынша өзгерістер');
    assert.equal(mail.get('auto-submitted'), 'auto-generated');
    assert.equal(mail.get('content-language'), 'kk');
    assert.equal(mail.get('list-unsubscribe-post'), 'List-Unsubscribe=One-Click');
    const unsub = /^<(https:\/\/baspana-remont\.duckdns\.org\/notify\/off\?t=[A-Za-z0-9_-]+)>$/.exec(mail.get('list-unsubscribe'));
    assert.ok(unsub, `List-Unsubscribe: ${mail.get('list-unsubscribe')}`);
    assert.match(mail.get('date'), /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} \+0000$/);
    assert.match(mail.get('message-id'), /^<[0-9a-f]{32}@gmail\.com>$/);
    const parts = mimeParts(mail);
    assert.ok(parts['text/plain'].text.includes('Әсем Қайратқызы'));
    assert.ok(parts['text/plain'].text.includes('\r\n'));
    assert.ok(parts['text/html'].text.includes(unsub[1].replace(/&/g, '&amp;')), 'ссылка отписки и в HTML');
    const contactHint = `Хаттар «Спам» қалтасына түспеуі үшін ${FROM} мекенжайын контактілерге қосыңыз.`;
    assert.ok(parts['text/plain'].text.includes(contactHint), 'внизу — добавить адрес From в контакты (на языке клиента)');
    assert.ok(parts['text/html'].text.includes(contactHint), 'и в HTML');
    assert.ok(!/display:none[^"]*color:#FFFFFF/i.test(parts['text/html'].text), 'нет белого текста на белом');

    // RFC 8058 §8: почтовая программа шлёт POST multipart/form-data без cookie — отписка сразу, без вопросов
    const token = new URL(unsub[1]).searchParams.get('t');
    const boundary = '---FormBoundaryjWmhtjORrn';
    const res = await fetch(`${e.ctx.base}/notify/off?t=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: `--${boundary}\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--${boundary}--\r\n`,
    });
    await res.arrayBuffer();
    assert.equal(res.status, 200);
    assert.equal(e.ctx.db.prepare('SELECT notify FROM users WHERE id = ?').get(c.id).notify, 0);
  });
});

// ---------------------------------------------------------------------------
describe('адрес отправителя: подсказка «добавьте в контакты» (§6 User.senderEmail, §8.2, §13)', () => {
  const SENDER = 'baspana.remont.astana@gmail.com';
  const SECRET = 'abcd efgh ijkl mnop';

  /** Приложение с владельцем и двумя клиентами; invite(id) — новое приглашение (по умолчанию первого клиента) и его GET. */
  async function setup(t, options) {
    const ctx = await start({ devLogin: true, publicUrl: PUBLIC_URL, ...options });
    t.after(ctx.close);
    const u = await seedUsers(ctx);
    return {
      ctx,
      u,
      me: (cookie) => ctx.api('GET', '/api/auth/me', undefined, { cookie }),
      invite: (userId = u.c1.id) => {
        const { token } = ctx.app.createInvite(userId);
        return ctx.api('GET', `/api/invites/${token}`, undefined, { headers: { 'X-Requested-With': null } });
      },
    };
  }

  it('SMTP: /api/auth/me (владелец и клиент), PATCH, dev-login и /api/invites/:token — только адрес, без имени, хоста и пароля', async (t) => {
    const smtp = smtpFromEnv(
      { SMTP_HOST: 'smtp.gmail.com', SMTP_USER: SENDER, SMTP_PASS: SECRET, MAIL_FROM: `Baspana Remont Astana <${SENDER}>` },
      PUBLIC_URL,
    );
    const e = await setup(t, { smtp });
    const responses = [
      await e.me(e.u.adminCookie),
      await e.me(e.u.c1Cookie),
      await e.ctx.api('PATCH', '/api/auth/me', { lang: 'kk' }, { cookie: e.u.c1Cookie }),
      await e.ctx.api('POST', '/api/auth/dev-login', { userId: e.u.c2.id }),
    ];
    for (const r of responses) {
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.user.senderEmail, SENDER);
    }
    const invite = await e.invite();
    assert.equal(invite.status, 200);
    assert.deepEqual(invite.body, { valid: true, name: 'Айгерим', linkLogin: true, senderEmail: SENDER });
    const bad = await e.ctx.api('GET', `/api/invites/${'x'.repeat(43)}`);
    assert.equal(bad.status, 404);
    assert.equal('senderEmail' in bad.body, false, 'по недействительной ссылке адреса нет');

    // Писем не будет — адрес не обещаем: владельцу (его приглашение печатает `npm run admin`)
    // и клиенту с выключенными письмами (воркер пишет только role = 'client' с notify = 1)
    assert.deepEqual((await e.invite(e.u.admin.id)).body, { valid: true, name: 'Азина', linkLogin: false });
    const off = await e.ctx.api('PATCH', `/api/clients/${e.u.c2.id}`, { notify: false }, { cookie: e.u.adminCookie });
    assert.equal(off.status, 200, off.text);
    assert.deepEqual((await e.invite(e.u.c2.id)).body, { valid: true, name: 'Бекзат', linkLogin: true });
    // в /api/auth/me адрес остаётся: «Настройки» сами прячут строку, пока письма выключены
    assert.equal((await e.me(e.u.c2Cookie)).body.user.senderEmail, SENDER);
    for (const r of [...responses, invite]) {
      for (const secret of [SECRET, SECRET.replace(/ /g, ''), 'smtp.gmail.com', 'Baspana Remont Astana']) {
        assert.ok(!r.text.includes(secret), `в ответе нет «${secret}»: ${r.text}`);
      }
    }

    // MAIL_FROM не задан — письма уходят от SMTP_USER, его и показываем
    const byUser = await setup(t, { smtp: smtpFromEnv({ SMTP_HOST: 'smtp.gmail.com', SMTP_USER: SENDER, SMTP_PASS: SECRET }, PUBLIC_URL) });
    assert.equal((await byUser.me(byUser.u.c1Cookie)).body.user.senderEmail, SENDER);
  });

  it('без SMTP (письма в OUTBOX_DIR), с подменным mailer и при неверном MAIL_FROM — адреса нет, ответы прежние', async (t) => {
    const variants = [
      {},
      { mailer: { async send() {} } },
      { smtp: { host: 'smtp.gmail.com', user: SENDER, pass: SECRET, from: 'Baspana <not an address>' } },
    ];
    for (const options of variants) {
      const e = await setup(t, options);
      for (const cookie of [e.u.adminCookie, e.u.c1Cookie]) {
        const me = await e.me(cookie);
        assert.equal(me.status, 200, me.text);
        assert.equal('senderEmail' in me.body.user, false, `нет senderEmail: ${me.text}`);
      }
      assert.deepEqual((await e.invite()).body, { valid: true, name: 'Айгерим', linkLogin: true });
    }
  });

  it('сводка: внизу «Чтобы письма не попадали в «Спам», добавьте … в контакты.» (ru, kk), адрес экранирован в HTML', () => {
    const base = {
      clientName: 'Айгерим',
      publicUrl: PUBLIC_URL,
      unsubscribeUrl: `${PUBLIC_URL}/notify/off?t=abc`,
      objects: [{ id: 1, title: 'Квартира', address: '', totals: { income: 0, expense: 0, balance: 0 }, changes: [] }],
    };
    const ruLine = `Чтобы письма не попадали в «Спам», добавьте ${SENDER} в контакты.`;
    const kkLine = `Хаттар «Спам» қалтасына түспеуі үшін ${SENDER} мекенжайын контактілерге қосыңыз.`;
    const ru = renderDigestEmail({ ...base, lang: 'ru', senderEmail: SENDER });
    const kk = renderDigestEmail({ ...base, lang: 'kk', senderEmail: SENDER });
    for (const [mail, line] of [[ru, ruLine], [kk, kkLine]]) {
      assert.ok(mail.text.includes(`${line}\n`), `текст: ${mail.text}`);
      assert.ok(mail.html.includes(line), 'HTML');
      assert.ok(mail.text.indexOf(line) < mail.text.indexOf('/notify/off'), 'перед строкой отписки');
    }

    const none = renderDigestEmail({ ...base, lang: 'ru' });
    assert.ok(!none.text.includes('Спам') && !none.html.includes('Спам'), 'адрес не передан — строки нет');
    assert.equal(none.text, ru.text.replace(`${ruLine}\n`, ''), 'остальной текст не меняется');

    const evil = renderDigestEmail({ ...base, lang: 'ru', senderEmail: '"x"<script>alert(1)</script>&@example.com' });
    assert.ok(!evil.html.includes('<script>'), 'адрес не вставлен как HTML');
    assert.ok(evil.html.includes('&quot;x&quot;&lt;script&gt;alert(1)&lt;/script&gt;&amp;@example.com'), 'адрес экранирован');
  });
});
