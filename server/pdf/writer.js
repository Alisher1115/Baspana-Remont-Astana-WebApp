// Низкоуровневый PDF-writer: объекты, потоки FlateDecode, xref с точными смещениями, trailer (§9).
import zlib from 'node:zlib';
import crypto from 'node:crypto';

// --- Значения PDF -----------------------------------------------------------

class PdfName {
  constructor(v) {
    this.v = v;
  }
}
class PdfRef {
  constructor(n) {
    this.n = n;
  }
}
class PdfRaw {
  constructor(s) {
    this.s = s;
  }
}
class PdfText {
  constructor(s) {
    this.s = s;
  }
}
class PdfHex {
  constructor(buf) {
    this.buf = buf;
  }
}

/** /Name */
export const name = (v) => new PdfName(v);
/** n 0 R */
export const ref = (n) => new PdfRef(n);
/** Готовый фрагмент синтаксиса PDF (доверенный, без экранирования). */
export const raw = (s) => new PdfRaw(s);
/** Текстовая строка (Info, заголовки): ASCII → литерал, иначе UTF-16BE с BOM. */
export const text = (s) => new PdfText(String(s));
/** Байтовая hex-строка <…>. */
export const hex = (buf) => new PdfHex(Buffer.from(buf));

/** Число без экспоненты, до 3 знаков после точки. */
export function num(n) {
  if (!Number.isFinite(n)) throw new TypeError(`PDF: недопустимое число ${n}`);
  if (Number.isInteger(n)) return String(n);
  let s = n.toFixed(3);
  s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

function nameToken(v) {
  let out = '/';
  for (const b of Buffer.from(String(v), 'utf8')) {
    const regular = b > 0x20 && b < 0x7f && !'()<>[]{}/%#'.includes(String.fromCharCode(b));
    out += regular ? String.fromCharCode(b) : `#${b.toString(16).padStart(2, '0')}`;
  }
  return out;
}

function literalString(s) {
  return `(${s.replace(/[\\()]/g, (c) => `\\${c}`).replace(/\r/g, '\\r').replace(/\n/g, '\\n')})`;
}

function textString(s) {
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(s)) return literalString(s);
  const units = Buffer.alloc(2 + s.length * 2);
  units.writeUInt16BE(0xfeff, 0);
  for (let i = 0; i < s.length; i++) units.writeUInt16BE(s.charCodeAt(i), 2 + i * 2);
  return `<${units.toString('hex').toUpperCase()}>`;
}

/** Сериализация JS-значения в синтаксис PDF. Строки JS считаются уже готовым синтаксисом. */
export function serialize(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return num(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return v;
  if (v instanceof PdfName) return nameToken(v.v);
  if (v instanceof PdfRef) return `${v.n} 0 R`;
  if (v instanceof PdfRaw) return v.s;
  if (v instanceof PdfText) return textString(v.s);
  if (v instanceof PdfHex) return `<${v.buf.toString('hex').toUpperCase()}>`;
  if (Array.isArray(v)) return `[${v.map(serialize).join(' ')}]`;
  if (typeof v === 'object') {
    const parts = [];
    for (const [k, val] of Object.entries(v)) {
      if (val === undefined) continue;
      parts.push(`${nameToken(k)} ${serialize(val)}`);
    }
    return `<< ${parts.join(' ')} >>`;
  }
  throw new TypeError(`PDF: не умею сериализовать ${typeof v}`);
}

// --- Документ ---------------------------------------------------------------

export class PdfWriter {
  constructor() {
    /** objects[n] = тело объекта (между «n 0 obj» и «endobj»): Buffer или массив Buffer-частей. */
    this.objects = [null];
  }

  /** Резервирует номер объекта, тело задаётся позже через set/setStream. */
  alloc() {
    this.objects.push(null);
    return this.objects.length - 1;
  }

  /** Задаёт тело объекта-значения. */
  set(n, value) {
    this.#check(n);
    this.objects[n] = Buffer.from(serialize(value), 'latin1');
    return n;
  }

  /** Добавляет объект-значение, возвращает номер. */
  add(value) {
    return this.set(this.alloc(), value);
  }

  /**
   * Задаёт поток. dict — словарь без /Length (и без /Filter при compress).
   * compress=true → FlateDecode через zlib.deflateSync.
   */
  setStream(n, dict, data, { compress = true } = {}) {
    this.#check(n);
    let body = Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1');
    const d = { ...dict };
    if (compress) {
      body = zlib.deflateSync(body);
      d.Filter = name('FlateDecode');
    }
    d.Length = body.length;
    this.objects[n] = Buffer.concat([
      Buffer.from(`${serialize(d)}\nstream\n`, 'latin1'),
      body,
      Buffer.from('\nendstream', 'latin1'),
    ]);
    return n;
  }

  /**
   * Поток с уже готовым (сжатым) содержимым и готовым словарём фильтров.
   * Тело не копируется (фото чеков бывают большими): части склеиваются один раз в toBuffer.
   */
  setRawStream(n, dict, body) {
    this.#check(n);
    const d = { ...dict, Length: body.length };
    this.objects[n] = [Buffer.from(`${serialize(d)}\nstream\n`, 'latin1'), body, Buffer.from('\nendstream', 'latin1')];
    return n;
  }

  addStream(dict, data, opts) {
    return this.setStream(this.alloc(), dict, data, opts);
  }

  #check(n) {
    if (!Number.isInteger(n) || n < 1 || n >= this.objects.length) throw new RangeError(`PDF: нет объекта ${n}`);
    if (this.objects[n] !== null) throw new Error(`PDF: объект ${n} уже задан`);
  }

  /** Собирает файл: заголовок, объекты, xref, trailer, startxref, %%EOF. */
  toBuffer({ root, info }) {
    const chunks = [];
    let offset = 0;
    const push = (b) => {
      chunks.push(b);
      offset += b.length;
    };
    // Комментарий с байтами ≥ 128 — признак двоичного файла для транспорта.
    push(Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1'));
    const offsets = [0];
    for (let n = 1; n < this.objects.length; n++) {
      const body = this.objects[n];
      if (body === null) throw new Error(`PDF: объект ${n} зарезервирован, но не задан`);
      offsets[n] = offset;
      push(Buffer.from(`${n} 0 obj\n`, 'latin1'));
      if (Array.isArray(body)) for (const part of body) push(part);
      else push(body);
      push(Buffer.from('\nendobj\n', 'latin1'));
    }
    const xrefOffset = offset;
    const size = this.objects.length;
    let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (let n = 1; n < size; n++) xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
    push(Buffer.from(xref, 'latin1'));
    const id = crypto.randomBytes(16);
    const trailer = {
      Size: size,
      Root: ref(root),
      Info: info ? ref(info) : undefined,
      ID: [hex(id), hex(id)],
    };
    push(Buffer.from(`trailer\n${serialize(trailer)}\nstartxref\n${xrefOffset}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(chunks);
  }
}

/** Дата PDF: D:YYYYMMDDHHmmSSZ (UTC). */
export function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
  );
}
