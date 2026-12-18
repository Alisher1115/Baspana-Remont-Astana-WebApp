// PDF-отчёт по объекту (§9): шапка с логотипом, уравнение остатка, таблицы «Доходы» и «Расходы»,
// по желанию — приложение «Фото чеков». Все строки — из server/i18n.
// Цвета — как в кабинете (цвета логотипа): бордовый — расход и линия шапки, золотой — доход, плашка
// «Остаток», рамка уравнения и ромбы орнамента. Заливки светлые — отчёт печатается и на ч/б принтере.
import fs from 'node:fs';
import path from 'node:path';
import { PdfDocument, A4 } from './layout.js';
import { t, formatMoney, formatDate, normalizeLang } from '../i18n/index.js';

export { A4 };

const COLORS = {
  black: '#000000',
  ink2: '#5C524E', // второстепенный текст, 7.6:1 к белому
  line: '#E6DACB', // тонкие разделители
  burgundy: '#7A1C25', // бордовый логотипа: суммы расходов, линия шапки, перерасход
  gold: '#E5B352', // золото логотипа: плашка «Остаток», остаток на полосе
  goldDeep: '#C8902A', // рамка уравнения, ромбы, золотая линия
  goldInk: '#8A6116', // знаки − и =, обводка плашки
  cream: '#F7EEDF', // поле уравнения
  white: '#FFFFFF',
};

const MARGIN = 40;
const FOOTER_BASELINE = A4.height - 22; // подвал — внутри нижнего поля
const CONTENT_BOTTOM = A4.height - MARGIN;
const CONTENT_WIDTH = A4.width - MARGIN * 2;
const LOGO_WIDTH = 180;

/** Сколько байт фото чеков встраивается в один отчёт; остальные фото — заглушкой «не вошло в отчёт». */
export const MAX_REPORT_PHOTO_BYTES = 100 * 1024 * 1024;

// --- Поиск шрифтов -----------------------------------------------------------

function fileExists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Пары «обычный + жирный» в порядке §9. */
function candidatePairs(env) {
  const pairs = [
    ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
    ['/usr/share/fonts/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf'],
    ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/arialbd.ttf'],
  ];
  // Windows не на диске C: — та же пара в %WINDIR%\Fonts.
  const winDir = env.WINDIR || env.windir || env.SystemRoot;
  if (winDir) {
    const dir = winDir.replace(/\\/g, '/').replace(/\/+$/, '');
    if (dir.toLowerCase() !== 'c:/windows') pairs.push([`${dir}/Fonts/arial.ttf`, `${dir}/Fonts/arialbd.ttf`]);
  }
  pairs.push(
    ['/Library/Fonts/Arial.ttf', '/Library/Fonts/Arial Bold.ttf'],
    ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'],
  );
  return pairs;
}

/**
 * Шрифты для PDF (§9): PDF_FONT_REGULAR / PDF_FONT_BOLD, иначе первый существующий из списка.
 * Жирного нет → обычный. Ничего нет → null.
 * Явно заданный PDF_FONT_REGULAR возвращается как есть: если файла нет, отчёт ответит 503,
 * а не молча возьмёт другой шрифт.
 */
export function findPdfFonts(env = process.env) {
  const envRegular = (env.PDF_FONT_REGULAR || '').trim();
  const envBold = (env.PDF_FONT_BOLD || '').trim();
  if (envRegular) {
    return { regular: envRegular, bold: envBold && fileExists(envBold) ? envBold : envRegular };
  }
  for (const [regular, bold] of candidatePairs(env)) {
    if (fileExists(regular)) {
      const b = envBold && fileExists(envBold) ? envBold : fileExists(bold) ? bold : regular;
      return { regular, bold: b };
    }
  }
  return null;
}

// --- Вспомогательное ---------------------------------------------------------

/** Дата и время формирования по времени Казахстана (UTC+5, единый пояс с 2024 г.). */
function formatGeneratedAt(date) {
  const d = new Date((date instanceof Date ? date : new Date()).getTime() + 5 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  const iso = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  return `${formatDate(iso)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function oneLine(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function byDateDesc(a, b) {
  const da = String(a.date || '');
  const db = String(b.date || '');
  if (da !== db) return da < db ? 1 : -1;
  return (Number(b.id) || 0) - (Number(a.id) || 0);
}

/**
 * Подпись «Потрачено N % внесённых денег» — так же, как в кабинете (public/js/ui/equation.js):
 * ненулевой расход, который округляется до 0 %, — «меньше 1 %»; без перерасхода — не больше 99 %.
 * → { key: 'pdf.spentLess' } | { key: 'pdf.spentShare', percent }. income > 0.
 */
export function spentShare(income, expense) {
  let percent = Math.round((expense / income) * 100);
  if (expense > 0 && percent === 0) return { key: 'pdf.spentLess' };
  if (percent >= 100 && expense < income) percent = 99;
  return { key: 'pdf.spentShare', percent };
}

/**
 * Читает фото для приложения «Фото чеков» асинхронно (не блокируя сервер), в порядке приложения:
 * сначала расходы, затем доходы, по дате убыв. Каждому photo ставит:
 *   data (Buffer) — прочитано; missing: true — файла нет или он не читается;
 *   skipped: true — превышен общий объём maxBytes (это и все следующие фото не встраиваются).
 * photo = { path, size? }. onMissing(photo, err) — для лога. → { loaded, missing, skipped }
 */
export async function loadReportPhotos(entries, { maxBytes = MAX_REPORT_PHOTO_BYTES, onMissing } = {}) {
  const list = (Array.isArray(entries) ? entries : []).slice().sort(byDateDesc);
  const ordered = [...list.filter((e) => e.kind === 'expense'), ...list.filter((e) => e.kind !== 'expense')];
  const stats = { loaded: 0, missing: 0, skipped: 0 };
  let left = maxBytes;
  let exhausted = false;
  for (const entry of ordered) {
    for (const photo of Array.isArray(entry.photos) ? entry.photos : []) {
      if (!photo || typeof photo !== 'object') continue;
      const declared = Number(photo.size);
      if (exhausted || (Number.isFinite(declared) && declared > left)) {
        exhausted = true;
        photo.skipped = true;
        stats.skipped += 1;
        continue;
      }
      let data;
      try {
        if (typeof photo.path !== 'string' || !photo.path) throw new Error('нет пути к файлу');
        data = await fs.promises.readFile(photo.path);
      } catch (err) {
        photo.missing = true;
        stats.missing += 1;
        if (onMissing) onMissing(photo, err);
        continue;
      }
      if (data.length > left) {
        exhausted = true;
        photo.skipped = true;
        stats.skipped += 1;
        continue;
      }
      left -= data.length;
      photo.data = data;
      stats.loaded += 1;
    }
  }
  return stats;
}

// --- Отчёт -------------------------------------------------------------------

class ReportLayout {
  constructor(doc, lang) {
    this.doc = doc;
    this.lang = lang;
    this.page = null;
    this.y = MARGIN;
    this.onNewPage = null; // повтор шапки таблицы при разрыве
  }

  tr(key, params) {
    return t(this.lang, key, params);
  }

  newPage() {
    this.page = this.doc.addPage();
    this.y = MARGIN;
    if (this.onNewPage) this.onNewPage();
  }

  /** Гарантирует место под блок высотой h, иначе — новая страница. */
  ensure(h) {
    if (this.y + h > CONTENT_BOTTOM) this.newPage();
  }

  /** Текст с переносом от текущего y; сдвигает y, возвращает высоту. */
  paragraph(str, { x = MARGIN, width = CONTENT_WIDTH, size = 10, bold = false, color = COLORS.black, lineHeight = size * 1.35, align = 'left' } = {}) {
    const lines = this.doc.wrap(str, size, width, bold);
    for (const line of lines) {
      const ax = align === 'right' ? x + width : align === 'center' ? x + width / 2 : x;
      this.page.text(line, ax, this.doc.baseline(this.y, size, lineHeight, bold), { size, bold, color, align });
      this.y += lineHeight;
    }
    return lines.length * lineHeight;
  }

  // --- Шапка -----------------------------------------------------------------

  header({ object, generatedAt, logoPath }) {
    const page = this.page;
    let logoBottom = this.y;
    let logoDrawn = false;
    if (logoPath) {
      try {
        const img = this.doc.addJpeg(`logo:${logoPath}`, fs.readFileSync(logoPath));
        const h = (LOGO_WIDTH * img.height) / img.width;
        page.image(img, MARGIN, this.y, LOGO_WIDTH, h);
        logoBottom = this.y + h;
        logoDrawn = true;
      } catch {
        // нет логотипа — не повод не отдавать отчёт
      }
    }
    if (!logoDrawn) {
      page.text(this.tr('brand'), MARGIN, this.y + 18, { size: 16, bold: true, color: COLORS.burgundy });
      logoBottom = this.y + 26;
    }
    const right = MARGIN + CONTENT_WIDTH;
    const titleSize = 15;
    const titleTop = Math.max(this.y, (this.y + logoBottom) / 2 - titleSize * 0.75);
    page.text(this.tr('pdf.title'), right, this.doc.baseline(titleTop, titleSize, titleSize * 1.3, true), {
      size: titleSize,
      bold: true,
      align: 'right',
    });
    this.y = Math.max(logoBottom, titleTop + titleSize * 1.3) + 10;
    // Двойная линия: бордовая и золотая, ромбы на концах золотой
    page.line(MARGIN, this.y, right, this.y, COLORS.burgundy, 1.5);
    page.line(MARGIN + 8, this.y + 3.5, right - 8, this.y + 3.5, COLORS.goldDeep, 0.6);
    page.diamond(MARGIN + 3, this.y + 3.5, 2.2, COLORS.goldDeep);
    page.diamond(right - 3, this.y + 3.5, 2.2, COLORS.goldDeep);
    this.y += 18;

    // Название объекта
    this.paragraph(oneLine(object.title), { size: 18, bold: true, lineHeight: 23 });
    this.y += 4;

    // Адрес, клиент, дата формирования
    const rows = [];
    if (oneLine(object.address)) rows.push([this.tr('pdf.address'), oneLine(object.address)]);
    if (object.clientName && oneLine(object.clientName)) rows.push([this.tr('pdf.client'), oneLine(object.clientName)]);
    rows.push([this.tr('pdf.generated'), formatGeneratedAt(generatedAt)]);
    const size = 10;
    const labelW = Math.max(...rows.map(([l]) => this.doc.textWidth(`${l}:`, size))) + 8;
    for (const [label, value] of rows) {
      const top = this.y;
      page.text(`${label}:`, MARGIN, this.doc.baseline(top, size, 14), { size, color: COLORS.ink2 });
      this.paragraph(value, { x: MARGIN + labelW, width: CONTENT_WIDTH - labelW, size, lineHeight: 14 });
    }
    this.y += 14;
  }

  // --- Уравнение «Внесено − Потрачено = Остаток» -------------------------------

  equation(totals) {
    const income = Math.round(Number(totals?.income) || 0);
    const expense = Math.round(Number(totals?.expense) || 0);
    const balance = Number.isFinite(Number(totals?.balance)) ? Math.round(Number(totals.balance)) : income - expense;
    const over = balance < 0;
    const page = this.page;
    const doc = this.doc;

    // Кремовое поле в двойной золотой рамке, ромбы в углах, «застёжка» из ромбов по центру сверху.
    const frameTop = this.y + 6;
    const padX = 16;
    const innerX = MARGIN + padX;
    const innerW = CONTENT_WIDTH - padX * 2;
    const opW = 22;
    const cellW = (innerW - opW * 2) / 3;
    const pad = 9;
    const plateH = 50;
    const top = frameTop + 20;
    const labelSize = 9;
    const labelBase = top + pad + labelSize;
    const numberBase = top + plateH - pad - 2;
    const barH = 6;
    const barTop = top + plateH + 12;
    const capSize = 9;
    const capLh = 13;

    let caption;
    if (over) caption = this.tr('pdf.overspendNote', { amount: formatMoney(-balance) });
    else if (income <= 0) caption = this.tr('pdf.noIncome');
    else {
      const share = spentShare(income, expense);
      caption = this.tr(share.key, { percent: share.percent });
    }
    const capLines = doc.wrap(caption, capSize, innerW, over);
    const capTop = barTop + barH + 5;
    const frameH = capTop + capLines.length * capLh + 14 - frameTop;

    const right = MARGIN + CONTENT_WIDTH;
    const bottom = frameTop + frameH;
    page.fillRect(MARGIN, frameTop, CONTENT_WIDTH, frameH, COLORS.cream);
    page.strokeRect(MARGIN, frameTop, CONTENT_WIDTH, frameH, COLORS.goldDeep, 0.9);
    page.strokeRect(MARGIN + 3, frameTop + 3, CONTENT_WIDTH - 6, frameH - 6, COLORS.goldDeep, 0.5);
    for (const [x, y] of [
      [MARGIN + 9, frameTop + 9],
      [right - 9, frameTop + 9],
      [MARGIN + 9, bottom - 9],
      [right - 9, bottom - 9],
    ]) {
      page.diamond(x, y, 2.4, COLORS.goldDeep);
    }
    const cx = MARGIN + CONTENT_WIDTH / 2;
    page.fillRect(cx - 17, frameTop - 1, 34, 5, COLORS.white);
    page.diamond(cx, frameTop + 1.5, 5, COLORS.goldDeep);
    page.diamond(cx - 11, frameTop + 1.5, 1.8, COLORS.goldDeep);
    page.diamond(cx + 11, frameTop + 1.5, 1.8, COLORS.goldDeep);

    const fit = (str, maxW) => {
      let size = 18;
      while (size > 8 && doc.textWidth(str, size, true) > maxW) size -= 0.5;
      return size;
    };

    const cells = [
      { label: this.tr('totals.income'), value: formatMoney(income), x: innerX },
      { label: this.tr('totals.expense'), value: formatMoney(expense), x: innerX + cellW + opW },
      { label: this.tr('totals.balance'), value: formatMoney(balance), x: innerX + (cellW + opW) * 2, plate: true },
    ];
    const sizes = cells.map((c) => fit(c.value, cellW - pad * 2));
    const numberSize = Math.min(...sizes); // единый кегль для трёх сумм
    for (const c of cells) {
      let color = COLORS.black;
      let labelColor = COLORS.ink2;
      let x = c.x;
      if (c.plate) {
        if (over) page.fillRect(c.x, top, cellW, plateH, COLORS.burgundy);
        else {
          page.fillRect(c.x, top, cellW, plateH, COLORS.gold);
          page.strokeRect(c.x, top, cellW, plateH, COLORS.goldInk, 0.6);
        }
        color = over ? COLORS.white : COLORS.black;
        labelColor = color;
        x = c.x + pad;
      }
      const label = c.plate && over ? `${c.label} (${this.tr('totals.overspend').toLowerCase()})` : c.label;
      page.text(label, x, labelBase, { size: labelSize, color: labelColor, bold: Boolean(c.plate) });
      page.text(c.value, x, numberBase, { size: numberSize, bold: true, color });
    }
    // Знаки «−» и «=» — крупные, золотисто-коричневые, посередине между концом предыдущей суммы
    // и началом следующей (у «=» — краем плашки), как в кабинете. Знак вплотную к следующей сумме
    // читался бы как её минус: «−1 045 000 ₸».
    const valueEnd = (c) => c.x + doc.textWidth(c.value, numberSize, true);
    const opX = (i) => (valueEnd(cells[i]) + cells[i + 1].x) / 2;
    page.text('\u2212', opX(0), numberBase, { size: 18, color: COLORS.goldInk, align: 'center' });
    page.text('=', opX(1), numberBase, { size: 18, color: COLORS.goldInk, align: 'center' });

    // Полоса: бордовая — потрачено от внесённого, золотая — остаток
    if (income > 0) {
      const share = over ? 1 : Math.min(1, expense / income);
      const spentW = innerW * share;
      if (spentW > 0) page.fillRect(innerX, barTop, spentW, barH, COLORS.burgundy);
      if (innerW - spentW > 0) page.fillRect(innerX + spentW, barTop, innerW - spentW, barH, COLORS.gold);
    } else {
      page.fillRect(innerX, barTop, innerW, barH, over ? COLORS.burgundy : COLORS.line);
    }

    let y = capTop;
    for (const line of capLines) {
      page.text(line, innerX, doc.baseline(y, capSize, capLh, over), {
        size: capSize,
        bold: over,
        color: over ? COLORS.burgundy : COLORS.ink2,
      });
      y += capLh;
    }
    this.y = bottom + 22;
  }

  // --- Таблицы ------------------------------------------------------------------

  /**
   * columns: [{ key, title, width (null — резиновая), align }]
   * rows: [{ cells: { key: string } }]
   */
  /** Золотой ромб перед заголовком раздела; у расходов — бордовая сердцевина. */
  marker(kind, x, cy, r) {
    if (kind === 'expense') this.page.diamond(x + r, cy, r, COLORS.burgundy, { color: COLORS.goldDeep, width: 1 });
    else this.page.diamond(x + r, cy, r, COLORS.gold, { color: COLORS.goldDeep, width: 0.75 });
    return 2 * r + 7;
  }

  table({ title, total, kind, amountColor, columns, rows, emptyText }) {
    const doc = this.doc;
    const size = 10;
    const lh = 13;
    const padY = 5;
    const padX = 6;
    const fixed = columns.reduce((s, c) => s + (c.width || 0), 0);
    const cols = columns.map((c) => ({ ...c, w: c.width || CONTENT_WIDTH - fixed }));
    let x = MARGIN;
    for (const c of cols) {
      c.x = x;
      x += c.w;
    }

    const titleSize = 13;
    const titleH = 24;
    const headH = 20;

    const drawTitle = (continued) => {
      const top = this.y;
      const label = continued ? this.tr('pdf.continued', { title }) : title;
      const size_ = continued ? 11 : titleSize;
      const base = doc.baseline(top, size_, titleH, true);
      const indent = this.marker(kind, MARGIN + 1, base - size_ * 0.35, continued ? 3.2 : 4);
      this.page.text(label, MARGIN + 1 + indent, base, { size: size_, bold: true });
      if (!continued) {
        this.page.text(total, MARGIN + CONTENT_WIDTH, base, { size: titleSize, bold: true, color: amountColor, align: 'right' });
      }
      this.y += titleH + 2;
    };
    const drawHead = () => {
      const top = this.y;
      const base = doc.baseline(top, 9, headH);
      for (const c of cols) {
        const tx = c.align === 'right' ? c.x + c.w - padX : c.align === 'center' ? c.x + c.w / 2 : c.x + padX;
        this.page.text(c.title, tx, base, { size: 9, color: COLORS.ink2, align: c.align || 'left' });
      }
      this.y += headH;
      this.page.line(MARGIN, this.y, MARGIN + CONTENT_WIDTH, this.y, COLORS.black, 0.75);
    };

    const measureRow = (row) => {
      const wrapped = {};
      let lines = 1;
      for (const c of cols) {
        const v = row.cells[c.key] ?? '';
        wrapped[c.key] = c.wrap ? doc.wrap(v, size, c.w - padX * 2, row.bold) : [v];
        lines = Math.max(lines, wrapped[c.key].length);
      }
      return { wrapped, height: lines * lh + padY * 2 };
    };
    const drawRow = (row, m, { topLine = false } = {}) => {
      const top = this.y;
      if (row.fill) this.page.fillRect(MARGIN, top, CONTENT_WIDTH, m.height, row.fill);
      if (topLine) this.page.line(MARGIN, top, MARGIN + CONTENT_WIDTH, top, COLORS.black, 0.75);
      for (const c of cols) {
        const lines = m.wrapped[c.key];
        lines.forEach((line, i) => {
          const base = doc.baseline(top + padY + i * lh, size, lh, row.bold);
          const tx = c.align === 'right' ? c.x + c.w - padX : c.align === 'center' ? c.x + c.w / 2 : c.x + padX;
          const color = (row.colors && row.colors[c.key]) || COLORS.black;
          this.page.text(line, tx, base, { size, bold: Boolean(row.bold), color, align: c.align || 'left' });
        });
      }
      this.y += m.height;
      if (!row.noBottomLine) this.page.line(MARGIN, this.y, MARGIN + CONTENT_WIDTH, this.y, COLORS.line, 0.5);
    };

    const bodyRows = rows.length
      ? rows
      : [{ cells: { [cols.find((c) => c.wrap)?.key || cols[0].key]: emptyText }, colors: Object.fromEntries(cols.map((c) => [c.key, COLORS.ink2])) }];
    const measured = bodyRows.map((r) => measureRow(r));

    // Заголовок раздела не остаётся один внизу страницы: вместе с шапкой и первой строкой.
    this.ensure(titleH + 2 + headH + measured[0].height);
    drawTitle(false);
    drawHead();
    this.onNewPage = () => {
      drawTitle(true);
      drawHead();
    };
    bodyRows.forEach((row, i) => {
      this.ensure(measured[i].height);
      drawRow(row, measured[i]);
    });

    if (rows.length) {
      const amountCol = cols[cols.length - 1].key;
      const labelCol = cols.find((c) => c.wrap)?.key || cols[0].key;
      const totalRow = {
        bold: true,
        noBottomLine: true,
        cells: { [labelCol]: this.tr('pdf.total'), [amountCol]: total },
        colors: { [amountCol]: amountColor },
      };
      const m = measureRow(totalRow);
      this.ensure(m.height);
      drawRow(totalRow, m, { topLine: true });
    }
    this.onNewPage = null;
    this.y += 22;
  }

  // --- Приложение «Фото чеков» --------------------------------------------------

  photos(entries) {
    const items = [];
    for (const e of entries) {
      const list = Array.isArray(e.photos) ? e.photos : [];
      list.forEach((p, i) => items.push({ entry: e, photo: p, index: i + 1, count: list.length }));
    }
    if (!items.length) return;

    const doc = this.doc;
    const heading = (continued) => {
      const title = this.tr('pdf.photosTitle');
      const label = continued ? this.tr('pdf.continued', { title }) : title;
      const size = continued ? 12 : 16;
      const base = doc.baseline(this.y, size, size + 10, true);
      const indent = this.marker('expense', MARGIN + 1, base - size * 0.35, continued ? 3.2 : 4.5);
      this.page.text(label, MARGIN + 1 + indent, base, { size, bold: true });
      this.y += size + 10 + 10;
    };

    for (let i = 0; i < items.length; i += 2) {
      this.newPage();
      heading(i > 0);
      const gap = 18;
      const slotH = (CONTENT_BOTTOM - this.y - gap) / 2;
      items.slice(i, i + 2).forEach((item, k) => {
        const slotTop = this.y + k * (slotH + gap);
        this.photoSlot(item, slotTop, slotH);
      });
    }
  }

  photoSlot({ entry, photo, index, count }, top, height) {
    const doc = this.doc;
    const capSize = 9.5;
    const capLh = 13;
    let caption = this.tr('pdf.photoCaption', {
      date: formatDate(entry.date),
      description: oneLine(entry.description),
      amount: formatMoney(entry.amount),
    });
    if (count > 1) caption += ` (${index}/${count})`;
    const capLines = doc.wrap(caption, capSize, CONTENT_WIDTH, false).slice(0, 4);
    const capH = capLines.length * capLh;
    const boxH = height - capH - 8;

    // Байты фото обычно уже прочитаны заранее (loadReportPhotos); иначе — читаем файл здесь.
    let img = null;
    if (!photo?.skipped && !photo?.missing) {
      try {
        const file = photo?.path;
        const bytes = Buffer.isBuffer(photo?.data) ? photo.data : null;
        if (!bytes && (typeof file !== 'string' || !file)) throw new Error('нет пути');
        const key = typeof file === 'string' && file ? `photo:${path.resolve(file)}` : `photo:#${entry.id}:${index}`;
        img = doc.addJpeg(key, bytes || fs.readFileSync(file));
      } catch {
        img = null;
      }
    }
    let y;
    if (img) {
      // Фото вписано в слот с сохранением пропорций; фото и подпись вместе — по центру слота.
      const scale = Math.min(CONTENT_WIDTH / img.width, boxH / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      const x = MARGIN + (CONTENT_WIDTH - w) / 2;
      const imgTop = top + (height - (h + 8 + capH)) / 2;
      this.page.image(img, x, imgTop, w, h);
      this.page.strokeRect(x, imgTop, w, h, COLORS.line, 0.5);
      y = imgTop + h + 8;
    } else {
      this.page.strokeRect(MARGIN, top, CONTENT_WIDTH, boxH, COLORS.line, 0.75);
      const note = this.tr(photo?.skipped ? 'pdf.photoSkipped' : 'pdf.photoMissing');
      const noteLines = doc.wrap(note, 11, CONTENT_WIDTH - 32, false).slice(0, 3);
      let noteY = top + boxH / 2 - ((noteLines.length - 1) * 15) / 2;
      for (const line of noteLines) {
        this.page.text(line, MARGIN + CONTENT_WIDTH / 2, noteY, { size: 11, color: COLORS.ink2, align: 'center' });
        noteY += 15;
      }
      y = top + boxH + 8;
    }
    for (const line of capLines) {
      this.page.text(line, MARGIN + CONTENT_WIDTH / 2, doc.baseline(y, capSize, capLh), {
        size: capSize,
        align: 'center',
      });
      y += capLh;
    }
  }
}

/**
 * Рисует отчёт и возвращает Buffer с PDF.
 * Бросает Error с code 'PDF_FONT_MISSING', если шрифт не читается (бэкенд → 503 pdf_font_missing).
 */
export function renderObjectReport({
  lang,
  object,
  entries = [],
  includePhotos = false,
  generatedAt = new Date(),
  fonts,
  logoPath,
}) {
  const L = normalizeLang(lang);
  if (!fonts || !fonts.regular) {
    const err = new Error('Не найден шрифт для PDF');
    err.code = 'PDF_FONT_MISSING';
    throw err;
  }
  const doc = new PdfDocument({ fonts });
  const r = new ReportLayout(doc, L);
  r.newPage();

  const obj = object || {};
  const list = (Array.isArray(entries) ? entries : []).slice().sort(byDateDesc);
  const incomes = list.filter((e) => e.kind === 'income');
  const expenses = list.filter((e) => e.kind === 'expense');
  const sum = (arr) => arr.reduce((s, e) => s + (Math.round(Number(e.amount)) || 0), 0);
  const totals = obj.totals || {
    income: sum(incomes),
    expense: sum(expenses),
    balance: sum(incomes) - sum(expenses),
  };

  r.header({ object: obj, generatedAt, logoPath });
  r.equation(totals);

  const photoCount = (e) => (Array.isArray(e.photos) ? e.photos.length : Number(e.photos) || 0);

  r.table({
    title: r.tr('pdf.incomes'),
    total: formatMoney(totals.income ?? sum(incomes)),
    kind: 'income',
    amountColor: COLORS.black,
    emptyText: r.tr('pdf.emptyIncomes'),
    columns: [
      { key: 'date', title: r.tr('pdf.col.date'), width: 72 },
      { key: 'description', title: r.tr('pdf.col.description'), width: null, wrap: true },
      { key: 'amount', title: r.tr('pdf.col.amount'), width: 112, align: 'right' },
    ],
    rows: incomes.map((e) => ({
      cells: { date: formatDate(e.date), description: String(e.description ?? ''), amount: formatMoney(e.amount) },
    })),
  });

  r.table({
    title: r.tr('pdf.expenses'),
    total: formatMoney(totals.expense ?? sum(expenses)),
    kind: 'expense',
    amountColor: COLORS.burgundy,
    emptyText: r.tr('pdf.emptyExpenses'),
    columns: [
      { key: 'date', title: r.tr('pdf.col.date'), width: 72 },
      { key: 'description', title: r.tr('pdf.col.description'), width: null, wrap: true },
      { key: 'photos', title: r.tr('pdf.col.photos'), width: 44, align: 'center' },
      { key: 'amount', title: r.tr('pdf.col.amount'), width: 112, align: 'right' },
    ],
    rows: expenses.map((e) => {
      const n = photoCount(e);
      return {
        cells: {
          date: formatDate(e.date),
          description: String(e.description ?? ''),
          photos: n > 0 ? String(n) : '',
          amount: formatMoney(e.amount),
        },
        colors: { amount: COLORS.burgundy },
      };
    }),
  });

  if (includePhotos) {
    // Сначала фото расходов (в порядке таблицы), затем — оставшиеся у доходов.
    r.photos([...expenses, ...incomes]);
  }

  return doc.finish({
    title: t(L, 'pdf.docTitle', { title: oneLine(obj.title) }),
    author: t(L, 'brand'),
    lang: L === 'kk' ? 'kk-KZ' : 'ru-RU',
    creationDate: generatedAt instanceof Date ? generatedAt : new Date(),
    footer: (n, total, page) => {
      const str = t(L, 'pdf.footer', { page: n, pages: total });
      page.text(str, A4.width / 2, FOOTER_BASELINE, { size: 8, color: COLORS.ink2, align: 'center' });
      const half = doc.textWidth(str, 8) / 2;
      page.diamond(A4.width / 2 - half - 8, FOOTER_BASELINE - 2.6, 2, COLORS.goldDeep);
      page.diamond(A4.width / 2 + half + 8, FOOTER_BASELINE - 2.6, 2, COLORS.goldDeep);
    },
  });
}
