// PDF-отчёт по объекту (§9): GET /api/objects/:id/report.pdf?lang=ru|kk&photos=0|1
import { HttpError, contentDisposition, sendBuffer } from '../http.js';
import { attachmentPath } from '../attachments.js';
import { createRateLimiter } from '../ratelimit.js';
import { loadEntries, requireObjectFor } from './objects.js';

const REPORT_NAME = { ru: 'Отчёт по объекту', kk: 'Нысан бойынша есеп' };

/** Не больше 30 отчётов за 15 минут на пользователя. */
export const REPORT_RATE = { limit: 30, windowMs: 15 * 60 * 1000 };
const BUSY_RETRY_AFTER = 5; // сек.

/**
 * Защита сервера от потока PDF-запросов (отчёт собирается в памяти и частично синхронно):
 * у пользователя одновременно не больше одного отчёта и не больше limit за windowMs.
 * enter(userId) → { ok: true, release() } | { ok: false, retryAfter } (сек.).
 */
export function createReportGuard({ limit = REPORT_RATE.limit, windowMs = REPORT_RATE.windowMs } = {}) {
  const limiter = createRateLimiter({ limit, windowMs });
  const running = new Set();
  return {
    enter(userId, now = Date.now()) {
      const key = String(userId);
      if (running.has(key)) return { ok: false, retryAfter: BUSY_RETRY_AFTER };
      const hit = limiter.hit(key, now);
      if (!hit.ok) return { ok: false, retryAfter: hit.retryAfter };
      running.add(key);
      let released = false;
      return {
        ok: true,
        release() {
          if (released) return;
          released = true;
          running.delete(key);
        },
      };
    },
    prune: (now) => limiter.prune(now),
  };
}

/**
 * Дата YYYY-MM-DD по времени Астаны (UTC+5) — та же, что «дата формирования» внутри PDF
 * (server/pdf/report.js). Часовой пояс VPS (обычно UTC) на имя файла не влияет.
 */
export function localDateString(d) {
  const a = new Date(d.getTime() + 5 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${a.getUTCFullYear()}-${pad(a.getUTCMonth() + 1)}-${pad(a.getUTCDate())}`;
}

/** Имя файла на языке отчёта: без управляющих и запрещённых в именах файлов символов. */
export function localizedFileName(lang, title, date) {
  // Кавычки убираем без пробела («ЖК «Есиль Парк», кв. 87» → «ЖК Есиль Парк, кв. 87»), прочее запрещённое — пробел.
  let clean = String(title)
    .replace(/["«»“”„]+/g, '')
    .replace(/[\u0000-\u001f\u007f\\/:*?<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if ([...clean].length > 80) clean = [...clean].slice(0, 80).join('').trim();
  return `${REPORT_NAME[lang] || REPORT_NAME.ru}${clean ? ` ${clean}` : ''} ${date}.pdf`;
}

export function registerReportRoutes(route) {
  route('GET', /^\/api\/objects\/(\d+)\/report\.pdf$/, async ({ app, db, req, res, user, params, query }) => {
    const object = requireObjectFor(db, user, params[0]);
    const pass = app.reportGuard.enter(Number(user.id));
    if (!pass.ok) {
      res.setHeader('Retry-After', String(pass.retryAfter));
      throw new HttpError(429, 'too_many');
    }
    try {
      await sendReport({ app, db, req, res, user, object, query });
    } finally {
      pass.release();
    }
  });
}

async function sendReport({ app, db, req, res, user, object, query }) {
  const qLang = query.get('lang');
  const lang = qLang === 'ru' || qLang === 'kk' ? qLang : user.lang === 'kk' ? 'kk' : 'ru';
  const includePhotos = query.get('photos') === '1';

  const pdf = await app.loadPdf();
  const fonts = app.pdfFonts
    ? { regular: app.pdfFonts.regular, bold: app.pdfFonts.bold || app.pdfFonts.regular }
    : pdf.findPdfFonts(process.env);
  if (!fonts || !fonts.regular) throw new HttpError(503, 'pdf_font_missing');

  const entries = loadEntries(db, object.id).map(({ row, photos }) => ({
    id: Number(row.id),
    kind: row.kind,
    amount: Number(row.amount),
    date: row.entry_date,
    description: row.description,
    // Все фото записи: число в таблице совпадает с кабинетом; нечитаемый файл — заглушка «Фото недоступно».
    photos: photos.map((p) => ({
      path: attachmentPath(app.uploadDir, p.file_name),
      size: Number(p.size),
      width: Number(p.width),
      height: Number(p.height),
    })),
  }));
  if (includePhotos) {
    const stats = await pdf.loadReportPhotos(entries, {
      onMissing: (p, err) => app.logger.warn(`[pdf] фото не читается: ${p.path} (${err && err.code ? err.code : err && err.message})`),
    });
    if (stats.skipped) app.logger.warn(`[pdf] объект #${object.id}: ${stats.skipped} фото не вошли в отчёт — превышен общий объём фото`);
  }

  const generatedAt = app.clock();
  let buffer;
  try {
    buffer = await pdf.renderObjectReport({
      lang,
      object: {
        id: object.id,
        title: object.title,
        address: object.address,
        clientName: object.client ? object.client.name : null,
        totals: object.totals,
      },
      entries,
      includePhotos,
      generatedAt,
      fonts,
      logoPath: app.logoPath,
    });
  } catch (err) {
    if (err && err.code === 'PDF_FONT_MISSING') {
      app.logger.error(`[pdf] шрифт не читается: ${err.message}`);
      throw new HttpError(503, 'pdf_font_missing');
    }
    throw err;
  }
  const date = localDateString(generatedAt);
  sendBuffer(req, res, 200, buffer, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': contentDisposition(
      'attachment',
      `report-${object.id}-${date}.pdf`,
      localizedFileName(lang, object.title, date),
    ),
    'Cache-Control': 'no-store',
  });
}
