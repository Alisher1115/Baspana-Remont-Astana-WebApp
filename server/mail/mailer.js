// Почтовый транспорт (§8.2): SMTP, если задан SMTP_HOST, иначе — файлы .eml в OUTBOX_DIR.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildMessage, MailError } from './message.js';
import { smtpSend } from './smtp.js';

const BRAND = 'Baspana Remont Astana';

function hostFromUrl(publicUrl) {
  try {
    const h = new URL(publicUrl).hostname.replace(/^\[|\]$/g, '');
    return h || 'localhost';
  } catch {
    return 'localhost';
  }
}

/** Домен для адреса отправителя по умолчанию и Message-ID: IP-адрес не годится → localhost. */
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

/**
 * createMailer({ smtp?: { host, port, secure, user, pass, from }, outboxDir, publicUrl })
 * → { mode: 'smtp' | 'outbox', from, send({ to, subject, text, html, headers }) → Promise<void> }
 * В режиме outbox письмо — валидный RFC 5322 .eml (UTF-8, multipart/alternative), папка создаётся.
 */
export function createMailer({ smtp, outboxDir, publicUrl } = {}) {
  const host = hostFromUrl(publicUrl);
  const domain = mailDomain(host);
  const useSmtp = Boolean(smtp && typeof smtp.host === 'string' && smtp.host.trim());
  const from = (smtp && smtp.from && String(smtp.from).trim()) || `${BRAND} <noreply@${domain}>`;

  async function send({ to, subject, text, html, headers } = {}) {
    const built = buildMessage({ from, to, subject, text, html, headers });
    if (useSmtp) {
      await smtpSend(
        { ...smtp, ehloName: smtp.ehloName || host, port: smtp.port, secure: smtp.secure },
        { from: built.from, to: built.to, raw: built.raw },
      );
      return;
    }
    // Ошибка конфигурации всплывает при отправке (воркер посчитает попытку), а не роняет запуск.
    if (!outboxDir) throw new MailError('не задан ни SMTP_HOST, ни OUTBOX_DIR', 'MAIL_NOT_CONFIGURED');
    await fs.promises.mkdir(outboxDir, { recursive: true });
    const file = path.join(outboxDir, `${stamp(new Date())}-${crypto.randomBytes(6).toString('hex')}.eml`);
    const tmp = `${file}.tmp`;
    await fs.promises.writeFile(tmp, built.raw, { encoding: 'utf8', flag: 'wx' });
    await fs.promises.rename(tmp, file);
  }

  return { mode: useSmtp ? 'smtp' : 'outbox', from, send };
}
