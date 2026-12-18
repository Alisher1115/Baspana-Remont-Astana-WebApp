// Запуск сервера: читает .env и переменные окружения (§2.1), вызывает createApp, слушает PORT.
import { createApp } from './app.js';
import { HttpError } from './http.js';
import { devLoginBanner, isLocalPublicUrl } from './auth/dev.js';
import {
  checkPublicUrl,
  envFlag,
  loadDotEnv,
  pdfFontsFromEnv,
  privacyFromEnv,
  providersFromEnv,
  resolveDbPath,
  resolveMinutes,
  resolveOutboxDir,
  resolvePort,
  resolvePublicUrl,
  resolveUploadDir,
  smtpFromEnv,
} from './env.js';

loadDotEnv();

const env = process.env;
const port = resolvePort(env.PORT);
const host = env.HOST && env.HOST.trim() ? env.HOST.trim() : '0.0.0.0';
const publicUrl = resolvePublicUrl(env);
const dbPath = resolveDbPath(env.DB_PATH);
const isProduction = env.NODE_ENV === 'production';

// Неверный PUBLIC_URL ломает вход через Google (redirect_uri), ссылки-приглашения и Secure у cookie —
// лучше не запускаться, чем запуститься и написать «Вход через: Google».
const publicUrlError = checkPublicUrl(publicUrl);
if (publicUrlError) {
  console.error(`Не удалось запустить кабинет: ${publicUrlError}. Исправьте PUBLIC_URL в .env.`);
  process.exit(1);
}

// DEV_LOGIN=1 работает только для локальной разработки: не при NODE_ENV=production
// и только если PUBLIC_URL — http://localhost (на сервере с доменом и HTTPS он отключается).
let devLogin = envFlag(env.DEV_LOGIN);
if (devLogin) {
  if (isProduction) {
    console.error('DEV_LOGIN=1 игнорируется: NODE_ENV=production. Уберите DEV_LOGIN из .env.');
    devLogin = false;
  } else if (!isLocalPublicUrl(publicUrl)) {
    console.error(
      `DEV_LOGIN=1 игнорируется: PUBLIC_URL=${publicUrl} — не http://localhost. Вход для разработки только на своём компьютере; уберите DEV_LOGIN из .env.`,
    );
    devLogin = false;
  } else {
    console.warn(devLoginBanner());
  }
}

const providers = providersFromEnv(env);
// Google принимает redirect_uri по http только для localhost
const googleNeedsHttps = Boolean(providers.google) && !publicUrl.toLowerCase().startsWith('https://') && !isLocalPublicUrl(publicUrl);
if (googleNeedsHttps) {
  console.warn(
    `Внимание: PUBLIC_URL=${publicUrl} — не https://. Google принимает адрес возврата по http только для localhost, ` +
      'поэтому вход через Google работать не будет, а cookie входа останутся без Secure. На сервере укажите https://…',
  );
}
const smtp = smtpFromEnv(env, publicUrl);
const uploadDir = resolveUploadDir(env, dbPath);
const outboxDir = resolveOutboxDir(env, dbPath);
const privacy = privacyFromEnv(env);

/**
 * Понятная причина сбоя запуска из-за настроек (без трассировки стека) или null —
 * тогда это не настройки, и в журнал идёт полная трассировка.
 */
function configError(err) {
  if (err instanceof HttpError) {
    // createApp проверяет данные только у ADMIN_EMAIL / ADMIN_NAME (bootstrapAdmin)
    const variable = err.field === 'name' ? 'ADMIN_NAME' : 'ADMIN_EMAIL';
    return `неверный ${variable} в .env (${err.message})`;
  }
  const code = String((err && err.code) || '');
  if (/^E[A-Z]+$/.test(code) || code.startsWith('ERR_SQLITE')) {
    // EACCES, ENOENT, EROFS, «unable to open database file»…: путь из .env или права на папку
    return `${err.message} — проверьте DB_PATH, UPLOAD_DIR, OUTBOX_DIR в .env и права на папки`;
  }
  return null;
}

let app;
try {
  app = createApp({
    dbPath,
    publicUrl,
    trustProxy: envFlag(env.TRUST_PROXY),
    devLogin,
    providers,
    uploadDir,
    outboxDir,
    smtp,
    notifyDelayMinutes: resolveMinutes(env.NOTIFY_DELAY_MINUTES, 10),
    notifyMaxDelayMinutes: resolveMinutes(env.NOTIFY_MAX_DELAY_MINUTES, 60),
    pdfFonts: pdfFontsFromEnv(env),
    adminEmail: env.ADMIN_EMAIL && env.ADMIN_EMAIL.trim() ? env.ADMIN_EMAIL.trim() : undefined,
    adminName: env.ADMIN_NAME && env.ADMIN_NAME.trim() ? env.ADMIN_NAME.trim() : undefined,
    privacyOperator: privacy.operator,
    privacyContactEmail: privacy.contactEmail,
  });
} catch (err) {
  const reason = configError(err);
  if (reason) console.error(`Не удалось запустить кабинет: ${reason}`);
  else console.error('Не удалось запустить кабинет:', err && err.stack ? err.stack : err);
  process.exit(1);
}

app.server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE' ? `Порт ${port} уже занят. Укажите другой в PORT.` : `Не удалось запустить сервер: ${err.message}`,
  );
  app.close();
  process.exit(1);
});

app.server.listen(port, host, () => {
  console.log(`Кабинет Baspana Remont Astana запущен: ${publicUrl}  (слушает ${host}:${port})`);
  console.log(`База данных: ${dbPath}`);
  console.log(`Фото чеков: ${app.uploadDir}`);
  if (smtp) console.log(`Письма: SMTP ${smtp.host}:${smtp.port} (${smtp.secure ? 'TLS' : 'STARTTLS'}), отправитель ${smtp.from}`);
  else console.log(`Письма: SMTP не настроен — письма складываются файлами .eml в ${app.outboxDir}`);
  if (googleNeedsHttps) console.log('Вход через Google не заработает: PUBLIC_URL не https:// (см. предупреждение выше).');
  else if (providers.google) console.log('Вход через: Google');
  else console.log('Вход через Google не настроен (нет GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) — см. README.');
  if (devLogin) console.log(`Вход для разработки: http://localhost:${port}/login`);
  console.log(`Политика конфиденциальности: ${publicUrl}/privacy`);
});

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`Получен ${signal}, останавливаюсь…`);
  const force = setTimeout(() => {
    app.close();
    process.exit(0);
  }, 5000);
  force.unref();
  app.server.close(() => {
    app.close();
    process.exit(0);
  });
  app.server.closeIdleConnections?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
