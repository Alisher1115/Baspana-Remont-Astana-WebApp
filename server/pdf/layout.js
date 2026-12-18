// Вёрстка поверх PdfWriter: страницы A4, текст с переносом по реальной ширине глифов,
// прямоугольники, линии, ромбы орнамента, JPEG. Координаты в API — от левого верхнего угла (y вниз), в пунктах.
import { PdfWriter, name, ref, text, pdfDate, num } from './writer.js';
import { PdfFont, loadFontFile } from './font.js';
import { readJpegInfo, jpegColorSpace } from './jpeg.js';

export const A4 = Object.freeze({ width: 595.28, height: 841.89 });

/** '#7A1C25' → 'r g b' в долях единицы. */
function rgb(hexColor) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hexColor || '');
  const v = m ? parseInt(m[1], 16) : 0;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => num(Math.round((c / 255) * 1000) / 1000)).join(' ');
}

export class PdfPage {
  constructor(doc) {
    this.doc = doc;
    this.ops = [];
  }

  #y(y) {
    return this.doc.pageHeight - y;
  }

  /** Залитый прямоугольник; (x, y) — левый верхний угол. */
  fillRect(x, y, w, h, color) {
    this.ops.push(`q ${rgb(color)} rg ${num(x)} ${num(this.#y(y + h))} ${num(w)} ${num(h)} re f Q`);
  }

  /** Рамка прямоугольника. */
  strokeRect(x, y, w, h, color, width = 0.5) {
    this.ops.push(`q ${rgb(color)} RG ${num(width)} w ${num(x)} ${num(this.#y(y + h))} ${num(w)} ${num(h)} re S Q`);
  }

  /**
   * Ромб (квадрат, повёрнутый на 45°) — орнамент логотипа. (cx, cy) — центр, r — половина диагонали.
   * stroke — необязательная обводка { color, width }.
   */
  diamond(cx, cy, r, color, stroke = null) {
    const path =
      `${num(cx)} ${num(this.#y(cy - r))} m ${num(cx + r)} ${num(this.#y(cy))} l ` +
      `${num(cx)} ${num(this.#y(cy + r))} l ${num(cx - r)} ${num(this.#y(cy))} l h`;
    const s = stroke ? ` ${rgb(stroke.color)} RG ${num(stroke.width ?? 0.75)} w 0 j` : '';
    this.ops.push(`q ${rgb(color)} rg${s} ${path} ${stroke ? 'B' : 'f'} Q`);
  }

  line(x1, y1, x2, y2, color, width = 0.5) {
    this.ops.push(
      `q ${rgb(color)} RG ${num(width)} w 0 J ${num(x1)} ${num(this.#y(y1))} m ${num(x2)} ${num(this.#y(y2))} l S Q`,
    );
  }

  /**
   * Строка текста без переноса. y — базовая линия.
   * opts: { bold, size, color, align: 'left'|'right'|'center' } (x — левый край / правый край / центр).
   */
  text(str, x, y, { bold = false, size = 10, color = '#000000', align = 'left' } = {}) {
    if (!str) return;
    const f = this.doc.font(bold);
    let tx = x;
    if (align !== 'left') {
      const w = f.font.width(str, size);
      tx = align === 'right' ? x - w : x - w / 2;
    }
    const c = rgb(color);
    // Нет отдельного жирного файла — имитация обводкой (режим 2: заливка + контур).
    const fake = f.fakeBold ? ` 2 Tr ${num(size * 0.035)} w ${c} RG` : '';
    this.ops.push(
      `q ${c} rg${fake} BT /${f.font.resName} ${num(size)} Tf 1 0 0 1 ${num(tx)} ${num(this.#y(y))} Tm ${f.font.encode(str)} Tj ET Q`,
    );
  }

  /** JPEG, вписанный в прямоугольник (x, y, w, h) — растягивание без учёта пропорций. */
  image(img, x, y, w, h) {
    this.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(this.#y(y + h))} cm /${img.resName} Do Q`);
  }
}

export class PdfDocument {
  /**
   * fonts: { regular: путь, bold?: путь } — бросает Error code 'PDF_FONT_MISSING', если шрифт не читается.
   */
  constructor({ fonts, width = A4.width, height = A4.height }) {
    this.pageWidth = width;
    this.pageHeight = height;
    this.writer = new PdfWriter();
    const regular = loadFontFile(fonts?.regular);
    const boldPath = fonts?.bold && fonts.bold !== fonts.regular ? fonts.bold : null;
    const bold = boldPath ? loadFontFile(boldPath) : null;
    const f1 = new PdfFont(regular, this.writer, 'F1');
    this.fontRegular = { font: f1, fakeBold: false };
    this.fontBold = bold ? { font: new PdfFont(bold, this.writer, 'F2'), fakeBold: false } : { font: f1, fakeBold: true };
    this.pages = [];
    this.images = new Map();
  }

  font(bold) {
    return bold ? this.fontBold : this.fontRegular;
  }

  /** Метрики для вёрстки: ascent/descent в долях кегля. */
  metrics(bold) {
    const f = this.font(bold).font;
    return { ascent: f.ascent / 1000, descent: -f.descent / 1000 };
  }

  /** Ширина строки в пунктах. */
  textWidth(str, size, bold = false) {
    return this.font(bold).font.width(str, size);
  }

  /** Базовая линия строки высотой lineHeight, начинающейся с top. */
  baseline(top, size, lineHeight, bold = false) {
    const { ascent, descent } = this.metrics(bold);
    return top + (lineHeight - (ascent + descent) * size) / 2 + ascent * size;
  }

  /**
   * Перенос текста по словам с учётом реальных ширин глифов.
   * Переводы строк в исходном тексте сохраняются; слово шире строки режется по символам.
   */
  wrap(str, size, maxWidth, bold = false) {
    const lines = [];
    const paragraphs = String(str ?? '').split(/\r\n|\r|\n/);
    for (const para of paragraphs) {
      // Переносим только по обычным пробелам; неразрывные (U+00A0, U+202F) держат суммы целиком.
      const words = para.replace(/[ \t\f\v\u2000-\u200A\u3000]+/g, ' ').trim();
      if (!words) continue;
      let line = '';
      for (const word of words.split(' ')) {
        if (!word) continue;
        const candidate = line ? `${line} ${word}` : word;
        if (this.textWidth(candidate, size, bold) <= maxWidth) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);
        if (this.textWidth(word, size, bold) <= maxWidth) {
          line = word;
          continue;
        }
        // Слово длиннее строки — режем по символам.
        let chunk = '';
        for (const ch of word) {
          if (chunk && this.textWidth(chunk + ch, size, bold) > maxWidth) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        line = chunk;
      }
      if (line) lines.push(line);
    }
    return lines.length ? lines : [''];
  }

  addPage() {
    const page = new PdfPage(this);
    this.pages.push(page);
    return page;
  }

  /**
   * Регистрирует JPEG (одинаковый ключ — один XObject). Бросает Error, если это не JPEG.
   * Возвращает { resName, width, height }.
   */
  addJpeg(key, bytes) {
    const hit = this.images.get(key);
    if (hit) return hit;
    const info = readJpegInfo(bytes);
    if (info.bitsPerComponent !== 8) throw new Error(`JPEG: ${info.bitsPerComponent} бит на компоненту не поддерживается`);
    const dict = {
      Type: name('XObject'),
      Subtype: name('Image'),
      Width: info.width,
      Height: info.height,
      ColorSpace: name(jpegColorSpace(info)),
      BitsPerComponent: 8,
      Filter: name('DCTDecode'),
    };
    if (info.components === 4 && info.adobe) dict.Decode = [1, 0, 1, 0, 1, 0, 1, 0];
    const n = this.writer.alloc();
    this.writer.setRawStream(n, dict, bytes);
    const img = { resName: `Im${this.images.size + 1}`, ref: n, width: info.width, height: info.height };
    this.images.set(key, img);
    return img;
  }

  /**
   * Собирает PDF. footer(pageNo, pageCount, page) вызывается для каждой страницы перед сериализацией
   * (номер «из M» известен только в конце).
   */
  finish({ title, lang, author, footer, creationDate = new Date() } = {}) {
    const w = this.writer;
    if (!this.pages.length) this.addPage();
    const total = this.pages.length;
    if (footer) this.pages.forEach((p, i) => footer(i + 1, total, p));

    const pagesRef = w.alloc();
    const resources = w.alloc();
    const pageRefs = [];
    for (const page of this.pages) {
      const content = w.addStream({}, page.ops.join('\n'));
      pageRefs.push(
        w.add({
          Type: name('Page'),
          Parent: ref(pagesRef),
          MediaBox: [0, 0, this.pageWidth, this.pageHeight],
          Resources: ref(resources),
          Contents: ref(content),
        }),
      );
    }
    w.set(pagesRef, { Type: name('Pages'), Kids: pageRefs.map(ref), Count: pageRefs.length });

    const fonts = { F1: ref(this.fontRegular.font.ref) };
    if (this.fontBold.font !== this.fontRegular.font) fonts.F2 = ref(this.fontBold.font.ref);
    const xobjects = {};
    for (const img of this.images.values()) xobjects[img.resName] = ref(img.ref);
    w.set(resources, {
      ProcSet: [name('PDF'), name('Text'), name('ImageB'), name('ImageC')],
      Font: fonts,
      XObject: this.images.size ? xobjects : undefined,
    });

    this.fontRegular.font.embed();
    if (this.fontBold.font !== this.fontRegular.font) this.fontBold.font.embed();

    const catalog = w.add({
      Type: name('Catalog'),
      Pages: ref(pagesRef),
      Lang: lang ? text(lang) : undefined,
      ViewerPreferences: { DisplayDocTitle: true },
    });
    const date = text(pdfDate(creationDate));
    const info = w.add({
      Title: title ? text(title) : undefined,
      Author: author ? text(author) : undefined,
      Producer: text('Baspana Remont Astana'),
      CreationDate: date,
      ModDate: date,
    });
    return w.toBuffer({ root: catalog, info });
  }
}
