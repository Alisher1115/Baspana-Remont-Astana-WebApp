// npm run mail:test -- --to azina@gmail.com [--lang ru|kk]
// Отправляет одно тестовое письмо через ту же почту, что и кабинет (§8.2): .env читается так же,
// как при запуске сервера, письмо уходит через createMailer() с настройками smtpFromEnv().
// Так можно проверить SMTP_… до того, как на них положатся письма клиентам.
// Пароль (SMTP_PASS) не печатается никогда: весь вывод проходит через redact().
// На сервере: cd /opt/baspana && sudo -u baspana -H npm run mail:test -- --to azina@gmail.com
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createMailer } from '../server/mail/mailer.js';
import { isSendingLimitReply } from '../server/mail/smtp.js';
import { PROJECT_ROOT, checkPublicUrl, loadDotEnv, resolvePublicUrl, smtpFromEnv } from '../server/env.js';

const BRAND = 'Baspana Remont Astana';
const LANGS = ['ru', 'kk'];
export const USAGE = 'Использование: npm run mail:test -- --to адрес@example.com [--lang ru|kk]';
const APP_PASSWORDS_URL = 'https://myaccount.google.com/apppasswords';
const GMAIL_HOSTS = new Set(['smtp.gmail.com', 'smtp.googlemail.com']);

const TEXTS = {
  ru: {
    subject: (code) => `${BRAND}: проверка почты (код ${code})`,
    greeting: 'Здравствуйте!',
    intro:
      `Это тестовое письмо из кабинета ${BRAND}. Раз оно дошло, почта для уведомлений клиентам ` +
      'настроена правильно: так же будут приходить письма-сводки об изменениях по объектам.',
    code: 'Код проверки',
    sent: 'Отправлено',
    astana: 'время Астаны',
    server: 'Сервер',
    from: 'Отправитель',
    cabinet: 'Кабинет',
    letters: 'Проверка букв',
    spam: 'Если письмо попало в «Спам», отметьте его как «Не спам»: тогда и письма клиентам реже будут попадать туда.',
    footer: 'Письмо отправлено командой проверки почты (npm run mail:test), отвечать на него не нужно.',
  },
  kk: {
    subject: (code) => `${BRAND}: поштаны тексеру (код ${code})`,
    greeting: 'Сәлеметсіз бе!',
    intro:
      `Бұл — ${BRAND} кабинетінен жіберілген сынақ хат. Хат келген болса, клиенттерге хабарлама ` +
      'жіберетін пошта дұрыс бапталған: нысандар бойынша өзгерістер туралы хаттар да осылай келеді.',
    code: 'Тексеру коды',
    sent: 'Жіберілген уақыты',
    astana: 'Астана уақыты',
    server: 'Сервер',
    from: 'Жіберуші',
    cabinet: 'Кабинет',
    letters: 'Әріптерді тексеру',
    spam: 'Хат «Спам» қалтасына түссе, оны «Спам емес» деп белгілеңіз: сонда клиенттерге хаттар да спамға сирек түседі.',
    footer: 'Хат поштаны тексеру командасымен (npm run mail:test) жіберілді, оған жауап берудің қажеті жоқ.',
  },
};

const KAZAKH_LETTERS = 'ә ғ қ ң ө ұ ү һ і — Ә Ғ Қ Ң Ө Ұ Ү Һ І';

// Цвета логотипа, как в письмах-сводках (server/mail/digest.js).
const C = { black: '#000000', ink2: '#5C524E', line: '#E6DACB', burgundy: '#7A1C25', goldDeep: '#C8902A', cream: '#F7EEDF', white: '#FFFFFF' };
const FONT = "Montserrat, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** «18.12.2026 23:40» по времени Астаны (Asia/Almaty); без ICU — UTC с пометкой. */
function astanaTime(date) {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Almaty',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(date)
        .map((p) => [p.type, p.value]),
    );
    return { value: `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}`, utc: false };
  } catch {
    return { value: `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`, utc: true };
  }
}

/** Тестовое письмо → { subject, text, html }. Все данные экранированы. */
export function buildTestMessage({ lang = 'ru', code, publicUrl, smtp, date = new Date() }) {
  const T = TEXTS[lang] || TEXTS.ru;
  const subject = T.subject(code);
  const time = astanaTime(date);
  const sentAt = time.utc ? time.value : `${time.value} (${T.astana})`;
  const rows = [
    [T.code, code],
    [T.sent, sentAt],
    [T.server, `${smtp.host}:${smtp.port}`],
    [T.from, smtp.from],
    [T.cabinet, publicUrl],
  ];
  const text = [
    T.greeting,
    '',
    T.intro,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    `${T.letters}: ${KAZAKH_LETTERS}.`,
    '',
    T.spam,
    '',
    T.footer,
    '',
  ].join('\n');

  const rule = (h, color) =>
    `<tr><td height="${h}" bgcolor="${color}" style="height:${h}px;line-height:${h}px;font-size:0;background:${color};">&nbsp;</td></tr>`;
  const cabinetLink = /^https?:\/\//i.test(publicUrl)
    ? `<a href="${escapeHtml(publicUrl)}" target="_blank" style="color:${C.burgundy};">${escapeHtml(publicUrl)}</a>`
    : escapeHtml(publicUrl);
  const rowHtml = ([k, v], i) =>
    `<tr><td style="padding:7px 12px;font-size:14px;color:${C.ink2};white-space:nowrap;">${escapeHtml(k)}</td>` +
    `<td style="padding:7px 12px;font-size:15px;color:${C.black};${i === 0 ? 'font-weight:700;letter-spacing:1px;' : ''}">` +
    `${i === rows.length - 1 ? cabinetLink : escapeHtml(v)}</td></tr>`;
  const html = [
    '<!DOCTYPE html>',
    `<html lang="${lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    `<title>${escapeHtml(subject)}</title>`,
    '</head>',
    `<body style="margin:0;padding:0;background:${C.white};color:${C.black};">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.white}" style="background:${C.white};">`,
    `<tr><td align="center" style="padding:20px 14px;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;font-family:${FONT};color:${C.black};">`,
    rule(6, C.burgundy),
    `<tr><td height="3" style="height:3px;line-height:3px;font-size:0;">&nbsp;</td></tr>`,
    rule(1, C.goldDeep),
    `<tr><td style="padding:16px 0 4px;font-size:18px;font-weight:800;color:${C.burgundy};">` +
      `<span style="color:${C.goldDeep};font-size:12px;vertical-align:2px;">&#9670;</span>&nbsp;${escapeHtml(BRAND)}</td></tr>`,
    `<tr><td style="padding:14px 0 4px;font-size:16px;line-height:1.5;">${escapeHtml(T.greeting)}</td></tr>`,
    `<tr><td style="padding:0 0 16px;font-size:16px;line-height:1.5;">${escapeHtml(T.intro)}</td></tr>`,
    `<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.cream}" ` +
      `style="border:1px solid ${C.goldDeep};border-collapse:separate;background:${C.cream};">${rows.map(rowHtml).join('')}</table></td></tr>`,
    `<tr><td style="padding:16px 0 4px;font-size:15px;line-height:1.5;">${escapeHtml(T.letters)}: <b>${escapeHtml(KAZAKH_LETTERS)}</b></td></tr>`,
    `<tr><td style="padding:4px 0 18px;font-size:15px;line-height:1.5;">${escapeHtml(T.spam)}</td></tr>`,
    `<tr><td style="padding:16px 0 0;border-top:1px solid ${C.line};font-size:13px;line-height:1.5;color:${C.ink2};">${escapeHtml(T.footer)}</td></tr>`,
    '</table>',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
  return { subject, text, html };
}

/** Убирает пароль (и его base64 — так он уходит в AUTH) из любого текста для вывода. */
export function redact(text, smtp) {
  let out = String(text ?? '');
  const pass = smtp && smtp.pass ? String(smtp.pass) : '';
  if (pass.length < 4) return out;
  const user = smtp.user ? String(smtp.user) : '';
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  const secrets = [b64(`\0${user}\0${pass}`), b64(pass), pass, pass.trim()].filter((s) => s.length >= 4);
  for (const s of secrets) out = out.split(s).join('***');
  return out;
}

/** Адрес из «Имя <a@b.kz>» или «a@b.kz», в нижнем регистре. */
function emailOf(value) {
  const s = String(value ?? '').trim();
  const m = /<([^<>]+)>\s*$/.exec(s);
  return (m ? m[1] : s).trim().toLowerCase();
}

const domainOf = (email) => email.slice(email.lastIndexOf('@') + 1);

/** Предупреждения о настройках до отправки (письмо всё равно отправляется). */
export function configWarnings(smtp, publicUrl) {
  const warnings = [];
  const urlError = checkPublicUrl(publicUrl);
  if (urlError) warnings.push(`${urlError}. С таким адресом кабинет не запустится, а ссылки в письмах будут неверными.`);
  const user = smtp.user ? String(smtp.user).toLowerCase() : '';
  const gmail = GMAIL_HOSTS.has(String(smtp.host).toLowerCase()) || /@(gmail|googlemail)\.com$/.test(user);
  const from = emailOf(smtp.from);
  if (smtp.port === 465 && !smtp.secure) warnings.push('порт 465 работает с SMTP_SECURE=1 (TLS сразу), а сейчас SMTP_SECURE=0.');
  if (smtp.port === 587 && smtp.secure) warnings.push('порт 587 работает с SMTP_SECURE=0 (STARTTLS), а сейчас SMTP_SECURE=1.');
  if (!user) {
    if (gmail) warnings.push('SMTP_USER пуст, а Gmail без логина письма не принимает: впишите полный адрес ящика.');
  } else if (!smtp.pass) {
    warnings.push('SMTP_PASS пуст. На сервере пароль кладёт команда baspana-set-smtp-pass (docs/DEPLOY.md, шаг 6.1).');
  } else if (gmail && !/^[a-z]{16}$/.test(String(smtp.pass))) {
    warnings.push(
      /^[a-z]{16}$/i.test(String(smtp.pass).replace(/\s+/g, ''))
        ? 'в SMTP_PASS есть пробелы или заглавные буквы: надёжнее вписать пароль приложения Google 16 строчными буквами подряд, без пробелов.'
        : 'SMTP_PASS не похож на пароль приложения Google (16 латинских букв). Обычный пароль от почты Gmail не подойдёт.',
    );
  }
  if (user && from) {
    if (gmail && from !== user) {
      warnings.push(`Gmail отправляет письма только от имени ящика ${user}: в MAIL_FROM укажите этот же адрес, иначе Gmail подменит отправителя.`);
    } else if (!gmail && domainOf(from) !== domainOf(user)) {
      warnings.push(`домен в MAIL_FROM (${domainOf(from)}) не совпадает с доменом SMTP_USER (${domainOf(user)}): письма могут не уйти или попасть в спам.`);
    }
  }
  return warnings;
}

const HINT_PORTS =
  'Порт 465 — с SMTP_SECURE=1 (TLS сразу), порт 587 — с SMTP_SECURE=0 (STARTTLS). Проверьте, что пара в .env именно такая.';
const HINT_FIREWALL =
  'Проверьте, открыт ли исходящий порт: nc -vz -w 5 smtp.gmail.com 465 (вместо smtp.gmail.com — ваш SMTP_HOST, вместо 465 — SMTP_PORT). ' +
  'Нет ответа — порт закрыт файрволом сервера или провайдером: попросите поддержку VPS открыть исходящие 465 и 587 ' +
  'или попробуйте SMTP_PORT=587 и SMTP_SECURE=0.';

/**
 * Ошибка отправки → { reason, hints: [] } на русском: что случилось и что сделать.
 * Понимает SmtpError (smtpCode, command, текст ответа), ошибки соединения, TLS и сертификатов, MailError.
 */
export function explainError(err, smtp = {}) {
  const message = String((err && err.message) || err || 'неизвестная ошибка');
  const m = /→\s*(\d{3})[ -]/.exec(message);
  const code = Number((err && err.smtpCode) || (m && m[1])) || 0;
  const reply = String((err && err.response) || message);
  const command = String((err && err.command) || '');
  const stage = String((err && err.stage) || '');
  const isAuth = stage === 'auth' || /AUTH/i.test(command) || /\bAUTH\b/.test(message);
  // Gmail: по имени сервера, по адресу ящика или по ответу сервера («… - gsmtp»)
  const gmail =
    GMAIL_HOSTS.has(String(smtp.host || '').toLowerCase()) ||
    /@(gmail|googlemail)\.com$/i.test(String(smtp.user || '').trim()) ||
    /\bgsmtp\b|support\.google\.com/i.test(`${reply} ${message}`);
  const hints = [];

  if (err && (err.name === 'MailError' || /^MAIL_/.test(String(err.code || '')))) {
    hints.push('Проверьте адрес в --to и адрес в MAIL_FROM: нужен вид имя@домен, например Baspana Remont Astana <ящик@gmail.com>.');
  } else if (code === 534 && /5\.7\.9/.test(reply)) {
    hints.push(
      'Gmail требует пароль приложения: в SMTP_PASS сейчас обычный пароль от аккаунта Google.',
      `Создайте пароль приложения на ${APP_PASSWORDS_URL} (страница есть, только если включена двухэтапная аутентификация — 2-Step Verification) и положите его в SMTP_PASS.`,
    );
  } else if (code === 534 || (code === 535 && /5\.7\.14/.test(reply))) {
    hints.push(
      'Google заблокировал вход в ящик. Войдите в этот ящик Gmail в браузере, подтвердите, что это вы (оповещение «Обнаружена попытка входа»), и повторите проверку.',
      `Используйте пароль приложения (${APP_PASSWORDS_URL}), а не обычный пароль от аккаунта.`,
    );
  } else if (code === 535 || (isAuth && code >= 500)) {
    if (gmail) {
      hints.push(
        'Gmail не принял логин или пароль (BadCredentials).',
        'SMTP_USER — полный адрес ящика, например ящик-компании@gmail.com.',
        `SMTP_PASS — пароль приложения: 16 латинских букв подряд, без пробелов, а не обычный пароль от почты. Создаётся на ${APP_PASSWORDS_URL}; страница есть, только если включена двухэтапная аутентификация (2-Step Verification).`,
        'Если пароль аккаунта Google меняли или пароль приложения удалили, старый пароль приложения больше не действует: создайте новый и положите его заново (docs/DEPLOY.md, шаг 6.1).',
      );
    } else {
      hints.push('Почтовый сервер не принял логин или пароль. SMTP_USER — обычно полный адрес ящика, SMTP_PASS — пароль ящика из панели хостинга (или пароль приложения, если сервис его требует).');
    }
  } else if (code === 530) {
    hints.push('Сервер требует вход: заполните SMTP_USER (полный адрес ящика) и SMTP_PASS.');
  } else if (isSendingLimitReply(reply)) {
    hints.push('Превышен суточный лимит отправки у почтового сервиса (у Gmail — около 500 писем в сутки). Подождите сутки.');
  } else if (code === 421 || code === 454 || code === 450 || code === 451) {
    hints.push('Сервер временно отказал (слишком много попыток или перегрузка). Подождите 10–15 минут и повторите.');
  } else if (stage === 'rcpt' || /RCPT/i.test(command) || /RCPT TO/.test(message)) {
    hints.push('Сервер не принял адрес получателя: проверьте адрес в --to.');
  } else if (stage === 'mail' || /MAIL FROM/i.test(command) || /MAIL FROM/.test(message)) {
    hints.push('Сервер не принял отправителя: в MAIL_FROM должен быть тот же ящик, что в SMTP_USER.');
  } else if (/(не поддерживает|не предлагает) STARTTLS/.test(message)) {
    hints.push('Сервер не предлагает шифрование, и пароль открытым текстом кабинет не отправляет.', HINT_PORTS);
  } else if (/certificate|self[- ]signed|altnames|issuer|CERT_|unable to verify/i.test(message)) {
    hints.push(
      'Не удалось проверить сертификат почтового сервера.',
      'SMTP_HOST должен быть точным именем сервера из инструкции почтового сервиса (для Gmail — smtp.gmail.com), а не IP-адресом или другим именем: сертификат выдан на это имя.',
      'Проверьте, что время на сервере точное: timedatectl → System clock synchronized: yes. Если сертификат «просрочен» при верном времени — обновите корневые сертификаты: sudo apt install --reinstall ca-certificates.',
    );
  } else if (/wrong version number|packet length too long|unknown protocol|tlsv1 alert|ssl3_get_record|tls_validate_record_header|disconnected before secure TLS/i.test(message)) {
    hints.push('TLS-соединение не получилось: похоже, SMTP_SECURE не подходит к порту.', HINT_PORTS);
  } else if (/нет соединения с .* за \d|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/.test(message)) {
    hints.push('Нет соединения с почтовым сервером (таймаут).', HINT_FIREWALL);
  } else if (/нет ответа \d|TLS-рукопожатие не завершилось/.test(message)) {
    hints.push('Соединение есть, но сервер молчит.', HINT_PORTS);
  } else if (/ENOTFOUND|EAI_AGAIN/.test(message)) {
    hints.push('Имя почтового сервера не найдено: проверьте SMTP_HOST (для Gmail — smtp.gmail.com) и что на сервере работает интернет.');
  } else if (/ECONNREFUSED/.test(message)) {
    hints.push('Сервер отказал в соединении: проверьте SMTP_HOST и SMTP_PORT (для Gmail — smtp.gmail.com и 465).');
  } else if (/ECONNRESET|закрыл соединение/.test(message)) {
    hints.push('Сервер оборвал соединение.', HINT_PORTS, HINT_FIREWALL);
  }
  return { reason: message, hints };
}

/** Строки сводки настроек (без пароля). */
function describeConfig(smtp, to, lang) {
  return [
    `  Сервер:      ${smtp.host}:${smtp.port} (${smtp.secure ? 'TLS сразу, SMTP_SECURE=1' : 'STARTTLS, SMTP_SECURE=0'})`,
    `  Логин:       ${smtp.user || '— (без входа)'}`,
    `  Пароль:      ${smtp.pass ? 'задан (не показывается)' : 'не задан'}`,
    `  Отправитель: ${smtp.from}`,
    `  Кому:        ${to}`,
    `  Язык письма: ${lang === 'kk' ? 'қазақша (kk)' : 'русский (ru)'}`,
  ];
}

/**
 * Запуск команды. io: { out(line), err(line) } — для вывода; env — переменные окружения.
 * → код выхода: 0 — сервер принял письмо, 1 — ошибка.
 */
export async function main(argv = process.argv.slice(2), { env = process.env, envFile = path.join(PROJECT_ROOT, '.env'), io } = {}) {
  let smtp = null;
  const out = (line = '') => (io ? io.out : console.log)(redact(line, smtp));
  const err = (line = '') => (io ? io.err : console.error)(redact(line, smtp));

  let args;
  try {
    ({ values: args } = parseArgs({
      args: argv,
      options: { to: { type: 'string' }, lang: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    err(`${e.message}\n${USAGE}`);
    return 1;
  }
  if (args.help) {
    out(USAGE);
    out('Отправляет одно тестовое письмо через почту из .env (SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_FROM) — так же, как кабинет отправляет письма клиентам.');
    return 0;
  }
  const to = String(args.to ?? '').trim();
  if (!to) {
    err(`Укажите, куда отправить тестовое письмо (--to).\n${USAGE}`);
    return 1;
  }
  const lang = String(args.lang ?? 'ru').trim().toLowerCase();
  if (!LANGS.includes(lang)) {
    err(`Язык письма: ru или kk, а не «${args.lang}».\n${USAGE}`);
    return 1;
  }

  // .env — как при запуске сервера (server/index.js): уже заданные переменные важнее файла
  let envReadable = true;
  try {
    fs.accessSync(envFile, fs.constants.R_OK);
  } catch (e) {
    envReadable = e.code === 'ENOENT' ? null : false;
  }
  if (env === process.env) loadDotEnv(envFile);

  const publicUrl = resolvePublicUrl(env);
  smtp = smtpFromEnv(env, publicUrl);
  if (!smtp) {
    if (envReadable === false) {
      err(`Нет прав читать ${envFile}. Запустите команду от пользователя кабинета:`);
      err('  cd /opt/baspana && sudo -u baspana -H npm run mail:test -- --to адрес@example.com');
      return 1;
    }
    err('Почта не настроена: SMTP_HOST пуст, поэтому кабинет не отправляет письма, а складывает их файлами .eml в папку outbox.');
    err(envReadable === null ? `Файл настроек не найден: ${envFile}` : `Файл настроек: ${envFile}`);
    err('');
    err('Чтобы отправлять письма через отдельный ящик Gmail компании, заполните в .env строки:');
    err('  SMTP_HOST=smtp.gmail.com');
    err('  SMTP_PORT=465');
    err('  SMTP_SECURE=1');
    err('  SMTP_USER=ящик-компании@gmail.com');
    err('  MAIL_FROM=Baspana Remont Astana <ящик-компании@gmail.com>');
    err(`и SMTP_PASS — пароль приложения Google (16 букв, ${APP_PASSWORDS_URL}).`);
    err('На сервере пароль кладёт команда baspana-set-smtp-pass, не показывая его на экране.');
    err('Подробно: README.md → «Почта», docs/DEPLOY.md → шаги 6.1 и 6.2.');
    return 1;
  }

  const mailer = createMailer({ smtp, publicUrl });
  if (mailer.mode !== 'smtp') {
    err('Почта не настроена: письмо не ушло бы на сервер SMTP. Проверьте SMTP_HOST в .env.');
    return 1;
  }

  out(`Проверка почты ${BRAND}`);
  for (const line of describeConfig({ ...smtp, from: mailer.from }, to, lang)) out(line);
  for (const w of configWarnings({ ...smtp, from: mailer.from }, publicUrl)) out(`Внимание: ${w}`);

  const code = crypto.randomBytes(3).toString('hex').toUpperCase();
  const message = buildTestMessage({ lang, code, publicUrl, smtp: { ...smtp, from: mailer.from } });
  out('Отправляю…');
  try {
    const info = await mailer.send({
      to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
    out('');
    out('Готово: почтовый сервер принял письмо.');
    if (info && typeof info === 'object' && info.response) out(`  Ответ сервера: ${String(info.response).slice(0, 300)}`);
    if (info && typeof info === 'object' && info.messageId) out(`  Message-ID:    ${info.messageId}`);
    out(`  Код проверки:  ${code} (он есть в теме и в тексте письма)`);
    out(`Через 1–2 минуты проверьте ящик ${to}, в том числе папку «Спам».`);
    return 0;
  } catch (e) {
    const { reason, hints } = explainError(e, smtp);
    err('');
    err(`Не удалось отправить письмо: ${reason}`);
    if (hints.length) {
      err('Что сделать:');
      for (const h of hints) err(`  - ${h}`);
    }
    err('Настройки — в .env (README.md → «Почта», docs/DEPLOY.md → шаг 6.1). После правки .env повторите проверку.');
    return 1;
  }
}

/** Запущен ли файл командой node (а не импортирован тестом). */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    const self = fs.realpathSync(fileURLToPath(import.meta.url));
    const started = fs.realpathSync(path.resolve(process.argv[1]));
    return process.platform === 'win32' ? self.toLowerCase() === started.toLowerCase() : self === started;
  } catch {
    return false;
  }
}

if (isMain()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      const secret = { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS };
      console.error(redact(`Не удалось проверить почту: ${e && e.message ? e.message : e}`, secret));
      process.exitCode = 1;
    },
  );
}
