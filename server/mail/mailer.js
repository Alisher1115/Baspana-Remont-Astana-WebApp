// Почтовый транспорт (§8.2): SMTP, если задан SMTP_HOST, иначе — файлы .eml в OUTBOX_DIR.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildMessage, parseAddress, MailError } from './message.js';
import { smtpSend } from './smtp.js';

export const BRAND = 'Baspana Remont Astana';

function hostFromUrl(publicUrl) {
  try {
    const h = new URL(publicUrl).hostname.replace(/^\[|\]$/g, '');
    return h || 'localhost';
  } catch {
    return 'localhost';
  }
}

/** Домен для адреса отправителя по умолчанию: IP-адрес не годится → localhost. */
function mailDomain(host) {
  return /^[a-z0-9.-]+$/i.test(host) && /[a-z]/i.test(host) ? host.toLowerCase() : 'localhost';
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
  );
}

const isGmailHost = (host) => /(^|\.)(gmail|googlemail)\.com$/i.test(String(host || '').trim());

/**
 * Отправитель: MAIL_FROM как есть; адрес без имени получает имя «Baspana Remont Astana».
 * Неверный MAIL_FROM — MailError (scope 'global'): ошибка настройки, а не письма.
 */
function resolveSender(value) {
  try {
    const parsed = parseAddress(value);
    return { name: parsed.name || BRAND, email: parsed.email };
  } catch (err) {
    throw new MailError(`MAIL_FROM: ${err.message}`, 'MAIL_CONFIG', { scope: 'global' });
  }
}

/** Предупреждения о настройке, которые не мешают запуску, но ведут к спаму или подмене отправителя. */
function configWarnings(smtp, sender) {
  const warnings = [];
  if (!smtp) return warnings;
  const user = String(smtp.user || '').trim().toLowerCase();
  if (isGmailHost(smtp.host)) {
    if (!user) warnings.push('SMTP_HOST — Gmail, но SMTP_USER не задан: без входа Gmail письма не примет');
    else if (user.includes('@') && sender.email.toLowerCase() !== user) {
      warnings.push(
        `адрес MAIL_FROM (${sender.email}) не совпадает с SMTP_USER (${user}): Gmail заменит отправителя на ${user}, ` +
          'если адрес не добавлен в Gmail как «Отправлять письма как»',
      );
    }
  }
  return warnings;
}

/**
 * createMailer({ smtp?: { host, port, secure, user, pass, from, replyTo? }, outboxDir, publicUrl })
 * → { mode: 'smtp' | 'outbox', from, senderEmail (адрес From без имени), warnings: string[],
 *     send({ to, subject, text, html, headers }) → Promise<{ messageId, response? (SMTP), file? (outbox) }> }
 * В режиме outbox письмо — валидный RFC 5322 .eml (UTF-8, multipart/alternative), папка создаётся.
 * EHLO — хост PUBLIC_URL; домен Message-ID — домен адреса From (для Gmail — @gmail.com);
 * адрес From и конверта (MAIL FROM) — один и тот же. Без MAIL_FROM (и SMTP_USER-адреса, см. smtpFromEnv)
 * отправитель — «Baspana Remont Astana <noreply@хост PUBLIC_URL>».
 */
export function createMailer({ smtp, outboxDir, publicUrl } = {}) {
  const host = hostFromUrl(publicUrl);
  const domain = mailDomain(host);
  const useSmtp = Boolean(smtp && typeof smtp.host === 'string' && smtp.host.trim());
  const configured = (smtp && smtp.from && String(smtp.from).trim()) || `${BRAND} <noreply@${domain}>`;
  const sender = resolveSender(configured);
  const replyTo = smtp && smtp.replyTo && String(smtp.replyTo).trim() ? String(smtp.replyTo).trim() : undefined;
  if (replyTo) {
    try {
      parseAddress(replyTo);
    } catch (err) {
      throw new MailError(`MAIL_REPLY_TO: ${err.message}`, 'MAIL_CONFIG', { scope: 'global' });
    }
  }

  async function send({ to, subject, text, html, headers } = {}) {
    const built = buildMessage({ from: sender, to, subject, text, html, replyTo, headers });
    if (useSmtp) {
      const result = await smtpSend(
        { ...smtp, ehloName: smtp.ehloName || host, port: smtp.port, secure: smtp.secure },
        { from: built.from, to: built.to, raw: built.raw },
      );
      return { messageId: built.messageId, response: result.response };
    }
    // Ошибка конфигурации всплывает при отправке (воркер приостановит рассылку), а не роняет запуск.
    if (!outboxDir) throw new MailError('не задан ни SMTP_HOST, ни OUTBOX_DIR', 'MAIL_NOT_CONFIGURED', { scope: 'global' });
    try {
      await fs.promises.mkdir(outboxDir, { recursive: true });
      const file = path.join(outboxDir, `${stamp(new Date())}-${crypto.randomBytes(6).toString('hex')}.eml`);
      const tmp = `${file}.tmp`;
      await fs.promises.writeFile(tmp, built.raw, { encoding: 'utf8', flag: 'wx' });
      await fs.promises.rename(tmp, file);
      return { messageId: built.messageId, file };
    } catch (err) {
      // диск или права: дело не в письме — рассылку приостанавливаем, письма ждут в очереди
      if (err && typeof err === 'object') Object.assign(err, { scope: 'global', temporary: true });
      throw err;
    }
  }

  return {
    mode: useSmtp ? 'smtp' : 'outbox',
    from: `${sender.name} <${sender.email}>`,
    senderEmail: sender.email,
    warnings: configWarnings(useSmtp ? smtp : null, sender),
    send,
  };
}
