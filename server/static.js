// Раздача public/ с защитой от выхода за папку и SPA fallback на index.html (§5.4).
// Пути /api/, /auth/, /notify/ сюда не попадают (их разбирает app.js), но на всякий случай — 404.
import fs from 'node:fs';
import path from 'node:path';
import { sendText } from './http.js';

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/**
 * Безопасный относительный путь внутри public/ или null.
 * Отклоняет: битое %-кодирование, «..» и «.» (в т. ч. %2e%2e), обратные слэши, NUL, «:».
 */
export function safeRelativePath(rawPath) {
  if (/%00|%5c/i.test(rawPath) || rawPath.includes('\\') || rawPath.includes('\0')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes(':')) return null;
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return null;
  const segments = decoded.split('/').filter((s) => s !== '');
  for (const s of segments) if (s === '.' || s === '..' || s.startsWith('.')) return null;
  return segments.join('/');
}

export function createStatic(publicDir) {
  const root = path.resolve(publicDir);
  const indexFile = path.join(root, 'index.html');

  async function sendFile(req, res, file) {
    let stat;
    try {
      stat = await fs.promises.stat(file);
    } catch {
      return false;
    }
    if (!stat.isFile()) return false;
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    res.setHeader('Content-Type', MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', stat.mtime.toUTCString());
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      res.end();
      return true;
    }
    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(stat.size));
      res.writeHead(200);
      res.end();
      return true;
    }
    const body = await fs.promises.readFile(file);
    res.setHeader('Content-Length', String(body.length));
    res.writeHead(200);
    res.end(body);
    return true;
  }

  const notFound = (req, res) => sendText(req, res, 404, 'Не найдено', { 'Cache-Control': 'no-cache' });
  const RESERVED = /^\/(?:api|auth|notify)(?:\/|$)/;

  /** GET/HEAD для путей вне /api/, /auth/ и /notify/. */
  return async function serveStatic(req, res, rawPath) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(req, res, 405, 'Метод не поддерживается', { Allow: 'GET, HEAD' });
      return;
    }
    const rel = safeRelativePath(rawPath);
    if (rel === null || RESERVED.test(`/${rel}`)) {
      notFound(req, res);
      return;
    }
    const hasExt = path.posix.extname(rel) !== '';
    if (hasExt) {
      const file = path.resolve(root, ...rel.split('/'));
      if (!file.startsWith(root + path.sep)) {
        notFound(req, res);
        return;
      }
      if (!(await sendFile(req, res, file))) notFound(req, res);
      return;
    }
    // Путь без расширения — маршрут интерфейса (History API): отдаём index.html.
    if (!(await sendFile(req, res, indexFile))) notFound(req, res);
  };
}
