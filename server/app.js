// Приложение: createApp(options) → { server, db, createUser, createInvite, runNotifications, close } (§11).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMemoryPath, openDb, systemClock } from './db.js';
import {
  HttpError,
  appendCookies,
  clientIp,
  discardBody,
  originMatchesHost,
  readJsonBody,
  redirect,
  sendError,
  sendHttpError,
  sendJson,
  sendNoContent,
  setSecurityHeaders,
} from './http.js';
import { createRateLimiter } from './ratelimit.js';
import { createStatic } from './static.js';
import { ensureDir } from './attachments.js';
import { createUser as createUserInDb } from './auth/users.js';
import { createInvite as createInviteInDb } from './auth/invites.js';
import { authenticate } from './auth/sessions.js';
import { createOAuth } from './auth/oauth.js';
import { bootstrapAdmin } from './auth/admin.js';
import { resolveProviderConfigs } from './auth/providers/index.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerObjectRoutes } from './routes/objects.js';
import { registerAttachmentRoutes } from './routes/attachments.js';
import { createReportGuard, registerReportRoutes } from './routes/report.js';
import { registerClientRoutes } from './routes/clients.js';
import { WORKER_INTERVAL_MS, createNotifier } from './notify/worker.js';
import { createUnsubscribeHandler } from './notify/unsubscribe.js';
import { PRIVACY_PATH, createPrivacyHandler } from './privacy.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SERVER_DIR, '..');
export const LOGO_PDF_PATH = path.join(SERVER_DIR, 'assets', 'logo-pdf.jpg');
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
/** Сколько хранятся отработанные события уведомлений и файлы писем в OUTBOX_DIR (§5.7, §8.2). */
const MAIL_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * Путь для журнала: токен ссылки для входа (/invite/<token>, /api/invites/<token>…) не пишется никогда —
 * это одноразовый ключ к кабинету клиента (§5.3).
 */
export function logPath(pathname) {
  return String(pathname).replace(/^(\/(?:api\/)?invites?\/)[^/]+/, '$1…');
}

/** Имена файлов, которые пишет mail/mailer.js: «YYYYMMDD-HHMMSS-<12 hex>.eml» и недописанные «….eml.tmp». */
const OUTBOX_FILE_RE = /^\d{8}-\d{6}-[0-9a-f]{12}\.eml(?:\.tmp)?$/;

/** Удаляет из папки писем только свои файлы с mtime не позже cutoffMs. Папки ещё нет — ничего не делает. */
function pruneOutbox(dir, cutoffMs) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
    throw err;
  }
  for (const name of names) {
    if (!OUTBOX_FILE_RE.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.lstatSync(file);
      if (st.isFile() && st.mtimeMs <= cutoffMs) fs.unlinkSync(file);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
  }
}

export function normalizePublicUrl(value, fallback = 'http://localhost:3000') {
  const s = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  return s.replace(/\/+$/, '');
}

/** Ленивая загрузка модуля; неудачная попытка не кэшируется. */
function lazy(load) {
  let promise = null;
  return () => {
    if (!promise) {
      promise = load().catch((err) => {
        promise = null;
        throw err;
      });
    }
    return promise;
  };
}

function minutesOption(value, fallback) {
  const n = Number(value);
  return value != null && Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * options (§11): { dbPath, publicUrl?, trustProxy?, devLogin?, providers?, uploadDir?, outboxDir?,
 *   smtp?, mailer?, notifyDelayMinutes?, notifyMaxDelayMinutes?, pdfFonts?, now?, adminEmail?, adminName?,
 *   privacyOperator?, privacyContactEmail? }
 * Дополнительно: publicDir? (по умолчанию ./public), logger? (по умолчанию console).
 */
export function createApp(options = {}) {
  const logger = options.logger || console;
  const clock =
    typeof options.now === 'function'
      ? () => {
          const d = options.now();
          return d instanceof Date ? d : new Date(d);
        }
      : systemClock;
  const publicUrl = normalizePublicUrl(options.publicUrl);
  const secure = publicUrl.toLowerCase().startsWith('https://');
  const trustProxy = Boolean(options.trustProxy);
  const dbPath = options.dbPath || path.join(PROJECT_ROOT, 'data', 'app.db');
  const inMemory = isMemoryPath(dbPath);
  const db = openDb(dbPath);

  // Папки фото и писем: заданные явно, рядом с файлом БД или (для ':memory:') новые во временной папке.
  const tempDirs = [];
  let uploadDir;
  let outboxDir;
  try {
    const dataDir = (given, name) => {
      if (given) return path.resolve(String(given));
      if (inMemory) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `baspana-${name}-`));
        tempDirs.push(dir);
        return dir;
      }
      return path.join(path.dirname(path.resolve(dbPath)), name);
    };
    uploadDir = ensureDir(dataDir(options.uploadDir, 'uploads'));
    outboxDir = dataDir(options.outboxDir, 'outbox');
  } catch (err) {
    db.close();
    throw err;
  }

  const configs = resolveProviderConfigs(options.providers);
  const oauth = createOAuth({ db, publicUrl, secure, configs, logger, clock });
  const serveStatic = createStatic(options.publicDir || path.join(PROJECT_ROOT, 'public'));
  const authLimiter = createRateLimiter();
  const inviteLimiter = createRateLimiter();
  const notifyLimiter = createRateLimiter();
  // PDF: не больше одного отчёта одновременно и 30 за 15 минут на пользователя.
  const reportGuard = createReportGuard();

  // Модули писем и PDF подгружаются при первом обращении.
  const loadDigest = lazy(() => import('./mail/digest.js'));
  const loadMailerModule = lazy(() => import('./mail/mailer.js'));
  const loadUnsubscribePage = lazy(() => import('./mail/unsubscribe-page.js'));
  const loadPdf = lazy(() => import('./pdf/report.js'));
  const getMailer = options.mailer
    ? () => Promise.resolve(options.mailer)
    : lazy(async () => {
        const { createMailer } = await loadMailerModule();
        return createMailer({ smtp: options.smtp, outboxDir, publicUrl });
      });
  /**
   * Адрес отправителя писем (из From, без имени и настроек SMTP) — для подсказки клиенту «добавьте в контакты»
   * (§6 User.senderEmail, §13). Только когда письма уходят через SMTP: в режиме outbox настоящего
   * отправителя нет → null. Неверный MAIL_FROM → null (об ошибке пишет воркер).
   */
  async function senderEmail() {
    try {
      const mailer = await getMailer();
      return mailer && mailer.mode === 'smtp' && mailer.senderEmail ? String(mailer.senderEmail) : null;
    } catch {
      return null;
    }
  }

  let closed = false;
  const app = {
    db,
    clock,
    logger,
    publicUrl,
    secure,
    devLogin: Boolean(options.devLogin),
    oauth,
    uploadDir,
    outboxDir,
    pdfFonts: options.pdfFonts && options.pdfFonts.regular ? options.pdfFonts : null,
    logoPath: LOGO_PDF_PATH,
    loadPdf,
    reportGuard,
    senderEmail,
  };

  const notifier = createNotifier({
    db,
    clock,
    logger,
    publicUrl,
    delayMinutes: minutesOption(options.notifyDelayMinutes, 10),
    maxDelayMinutes: minutesOption(options.notifyMaxDelayMinutes, 60),
    getMailer,
    loadDigest,
    isClosed: () => closed,
  });
  const handleNotify = createUnsubscribeHandler({ db, clock, publicUrl, loadPage: loadUnsubscribePage });
  // Политика конфиденциальности (§5.7): публичная HTML-страница сервера, не SPA.
  const handlePrivacy = createPrivacyHandler({
    publicUrl,
    operator: options.privacyOperator,
    contactEmail: options.privacyContactEmail,
  });

  // Маршруты API. id в путях — только цифры, иначе маршрут не совпадёт (→ 404).
  const routes = [];
  const route = (method, pattern, handler, opts = {}) => routes.push({ method, pattern, handler, ...opts });
  registerAuthRoutes(route);
  registerObjectRoutes(route);
  registerAttachmentRoutes(route);
  registerReportRoutes(route);
  registerClientRoutes(route);

  function matchRoute(method, pathname) {
    const m = method === 'HEAD' ? 'GET' : method;
    for (const r of routes) {
      if (r.method !== m) continue;
      const match = r.pattern.exec(pathname);
      if (!match) continue;
      const raw = match.slice(1);
      if (r.rawParams) return { route: r, params: raw };
      const params = raw.map(Number);
      if (params.some((n) => !Number.isSafeInteger(n) || n < 1)) return null;
      return { route: r, params };
    }
    return null;
  }

  function limited(req, res, limiter) {
    const limit = limiter.hit(clientIp(req, trustProxy));
    if (limit.ok) return false;
    res.setHeader('Retry-After', String(limit.retryAfter));
    return true;
  }

  async function handleApi(req, res, pathname, query) {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (!isRead) {
      const xrw = String(req.headers['x-requested-with'] || '').trim().toLowerCase();
      if (xrw !== 'fetch' || !originMatchesHost(req)) throw new HttpError(403, 'csrf');
    }
    if (pathname.startsWith('/api/invites/') && limited(req, res, inviteLimiter)) throw new HttpError(429, 'too_many');
    const match = matchRoute(req.method, pathname);
    let user = null;
    if (!match || !match.route.public) {
      const session = authenticate(db, req, secure, clock);
      if (!session) throw new HttpError(401, 'unauthorized');
      user = session.user;
      // Сессия клиента продлена (§5.4) — браузер получает cookie с новым Max-Age вместе с ответом.
      if (session.cookie) appendCookies(res, [session.cookie]);
      if (!match) throw new HttpError(404, 'not_found');
      if (match.route.admin && user.role !== 'admin') throw new HttpError(403, 'forbidden');
    }
    const body = isRead || match.route.rawBody ? {} : await readJsonBody(req);
    await match.route.handler({
      app,
      db,
      req,
      res,
      user,
      body,
      query,
      params: match.params,
      json: (status, data, headers) => sendJson(req, res, status, data, headers),
      noContent: (headers) => sendNoContent(req, res, headers),
    });
  }

  async function handleAuth(req, res, pathname, query) {
    if (limited(req, res, authLimiter)) {
      redirect(req, res, '/login?error=too_many');
      return;
    }
    const m = /^\/auth\/([a-z]+)\/(start|callback)$/.exec(pathname);
    // Только GET: start пишет строку в oauth_flows, callback обменивает code и создаёт сессию.
    // HEAD обязан быть без последствий (его шлют предзагрузчики и прокси) и иначе израсходовал бы
    // одноразовый state — настоящий GET получил бы expired. HEAD, POST и прочее → 404.
    const isGet = req.method === 'GET';
    if (m && m[2] === 'start' && isGet) {
      oauth.start(req, res, m[1], query);
      return;
    }
    // Google возвращает пользователя GET-редиректом; других callback'ов нет (прочие провайдеры → 404).
    if (m && m[2] === 'callback' && m[1] === 'google' && isGet) {
      await oauth.callback(req, res, 'google', query);
      return;
    }
    throw new HttpError(404, 'not_found');
  }

  async function handle(req, res) {
    setSecurityHeaders(res);
    const url = req.url || '/';
    const q = url.indexOf('?');
    const pathname = q === -1 ? url : url.slice(0, q);
    const query = new URLSearchParams(q === -1 ? '' : url.slice(q + 1));
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    const isAuth = pathname === '/auth' || pathname.startsWith('/auth/');
    const isNotify = pathname === '/notify' || pathname.startsWith('/notify/');
    const isPrivacy = pathname === PRIVACY_PATH || pathname === `${PRIVACY_PATH}/`;
    if (isApi || isAuth || isNotify) res.setHeader('Cache-Control', 'no-store');
    try {
      if (isApi) await handleApi(req, res, pathname, query);
      else if (isAuth) await handleAuth(req, res, pathname, query);
      else if (isNotify) {
        if (limited(req, res, notifyLimiter)) throw new HttpError(429, 'too_many');
        await handleNotify(req, res, pathname, query);
      } else if (isPrivacy) handlePrivacy(req, res, query);
      else await serveStatic(req, res, pathname);
    } catch (err) {
      if (err && err.aborted) return; // клиент оборвал запрос
      if (err instanceof HttpError) {
        // Ответ раньше, чем дочитано тело (например, фото к несуществующей записи): остаток выбрасываем.
        if (!req.complete && req.method !== 'GET' && req.method !== 'HEAD') discardBody(req);
        sendHttpError(req, res, err);
        return;
      }
      logger.error(`Ошибка при обработке ${req.method} ${logPath(pathname)}:`, err && err.stack ? err.stack : err);
      if (isAuth) redirect(req, res, '/login?error=failed');
      else sendError(req, res, 500, 'internal');
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      logger.error('Необработанная ошибка:', err && err.stack ? err.stack : err);
      try {
        if (!res.headersSent) sendError(req, res, 500, 'internal');
        else res.end();
      } catch {
        res.destroy();
      }
    });
  });

  // Периодическая чистка просроченных сессий, незавершённых входов, ссылок для входа и счётчиков частоты,
  // а также (§5.7, §8.2) отработанных событий уведомлений и файлов писем в OUTBOX_DIR старше 14 дней:
  // в них — содержимое записей, в том числе удалённых.
  function cleanup() {
    if (closed) return;
    let mailCutoffMs = null;
    try {
      const nowDate = clock();
      mailCutoffMs = nowDate.getTime() - MAIL_RETENTION_MS;
      const now = nowDate.toISOString();
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      db.prepare('DELETE FROM oauth_flows WHERE expires_at <= ?').run(now);
      db.prepare('DELETE FROM invites WHERE expires_at <= ?').run(now);
      db.prepare("DELETE FROM notification_events WHERE status <> 'pending' AND created_at <= ?").run(
        new Date(mailCutoffMs).toISOString(),
      );
      authLimiter.prune();
      inviteLimiter.prune();
      notifyLimiter.prune();
      reportGuard.prune();
    } catch (err) {
      logger.error('Ошибка чистки устаревших данных:', err && err.message);
    }
    if (mailCutoffMs == null || Number.isNaN(mailCutoffMs)) return;
    try {
      pruneOutbox(outboxDir, mailCutoffMs);
    } catch (err) {
      logger.error('Ошибка чистки старых писем в папке outbox:', err && err.message);
    }
  }
  cleanup();
  const cleanupTimer = setInterval(cleanup, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  // Воркер уведомлений: раз в 60 с (§8.2).
  const runNotifications = () => notifier.run();
  const notifyTimer = setInterval(() => {
    if (closed) return;
    runNotifications().catch((err) => logger.error('Ошибка рассылки уведомлений:', err && err.stack ? err.stack : err));
  }, WORKER_INTERVAL_MS);
  notifyTimer.unref();

  if (options.adminEmail) {
    bootstrapAdmin(db, publicUrl, { email: options.adminEmail, name: options.adminName }, logger, clock);
  }

  return {
    server,
    db,
    /** Папки фото и писем (для проверки в тестах). */
    uploadDir,
    outboxDir,
    /** Синхронно создаёт пользователя → User { id, name, email, role, lang, notify }. */
    createUser: (input) => createUserInDb(db, input, clock),
    /** Синхронно создаёт ссылку для входа (приглашение) → { token, url, expiresAt }. */
    createInvite: (userId) => createInviteInDb(db, publicUrl, userId, clock),
    /** Один проход воркера уведомлений → { sent, skipped, failed }. */
    runNotifications,
    /** Останавливает таймеры и закрывает БД (временные папки для ':memory:' удаляются). Сервер останавливает вызывающий. */
    close() {
      if (closed) return;
      closed = true;
      clearInterval(cleanupTimer);
      clearInterval(notifyTimer);
      db.close();
      for (const dir of tempDirs) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* временная папка — не критично */
        }
      }
    },
  };
}
