// Встраивание TrueType как Type0 / CIDFontType2 (Identity-H, CIDToGIDMap /Identity) с W и ToUnicode (§9).
import fs from 'node:fs';
import zlib from 'node:zlib';
import { parseTrueType } from './ttf.js';
import { name, ref, raw } from './writer.js';

// Разобранные шрифты и их сжатые байты кэшируются по пути + размеру + mtime:
// шрифт ~1 МБ, разбор и deflate на каждый отчёт были бы лишними.
const cache = new Map();

function fontError(file, cause) {
  const err = new Error(`Шрифт для PDF не прочитан: ${file}${cause ? ` (${cause.message || cause})` : ''}`);
  err.code = 'PDF_FONT_MISSING';
  if (cause) err.cause = cause;
  return err;
}

/** Загружает и разбирает .ttf. Ошибка чтения или разбора → Error с code 'PDF_FONT_MISSING'. */
export function loadFontFile(file) {
  if (typeof file !== 'string' || !file) throw fontError(String(file), new Error('путь не задан'));
  let st;
  try {
    st = fs.statSync(file);
    if (!st.isFile()) throw new Error('это не файл');
  } catch (e) {
    throw fontError(file, e);
  }
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let parsed;
  try {
    parsed = parseTrueType(fs.readFileSync(file));
  } catch (e) {
    throw fontError(file, e);
  }
  const entry = { file, parsed, compressed: null };
  for (const k of cache.keys()) if (k.startsWith(`${file}|`)) cache.delete(k);
  cache.set(key, entry);
  return entry;
}

function utf16Hex(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) out += str.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return out;
}

export class PdfFont {
  /**
   * @param {{file, parsed, compressed}} loaded — результат loadFontFile
   * @param {import('./writer.js').PdfWriter} writer
   * @param {string} resName — имя ресурса на странице, напр. 'F1'
   */
  constructor(loaded, writer, resName) {
    this.loaded = loaded;
    this.ttf = loaded.parsed;
    this.writer = writer;
    this.resName = resName;
    this.ref = writer.alloc(); // словарь Type0, заполняется в embed()
    this.scale = 1000 / this.ttf.unitsPerEm;
    /** gid → строка Unicode (для ToUnicode) */
    this.used = new Map([[0, '']]);
    this.ascent = this.ttf.ascent * this.scale; // в тысячных долях кегля
    this.descent = this.ttf.descent * this.scale;
    this.capHeight = this.ttf.capHeight * this.scale;
  }

  /** Код-пойнты строки → глифы (нет глифа → 0). */
  glyphs(str) {
    const out = [];
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      let gid = this.ttf.glyphId(cp);
      // Неразрывные и узкие пробелы рисуем обычным пробелом, если своего глифа нет.
      if (gid === 0 && (cp === 0xa0 || cp === 0x202f || cp === 0x2009)) gid = this.ttf.glyphId(0x20);
      out.push({ gid, ch });
    }
    return out;
  }

  /** Ширина строки в пунктах при кегле size. */
  width(str, size) {
    let w = 0;
    for (const { gid } of this.glyphs(str)) w += this.ttf.advance(gid);
    return (w * size) / this.ttf.unitsPerEm;
  }

  /** Строка → hex-строка 2-байтовых glyph id для оператора Tj; запоминает глифы для W/ToUnicode. */
  encode(str) {
    let out = '';
    for (const { gid, ch } of this.glyphs(str)) {
      if (!this.used.has(gid)) this.used.set(gid, ch);
      out += gid.toString(16).padStart(4, '0').toUpperCase();
    }
    return `<${out}>`;
  }

  /** Пишет в writer FontFile2, FontDescriptor, CIDFont, ToUnicode и сам Type0. Вызывать после вёрстки. */
  embed() {
    const w = this.writer;
    const ttf = this.ttf;
    const s = this.scale;
    const baseName = ttf.postScriptName || `Font${this.resName}`;

    if (!this.loaded.compressed) this.loaded.compressed = zlib.deflateSync(ttf.data);
    const fontFile = w.alloc();
    w.setRawStream(
      fontFile,
      { Length1: ttf.data.length, Filter: name('FlateDecode') },
      this.loaded.compressed,
    );

    let flags = 32; // Nonsymbolic
    if (ttf.isFixedPitch) flags |= 1;
    if (ttf.italicAngle !== 0) flags |= 64;
    const descriptor = w.add({
      Type: name('FontDescriptor'),
      FontName: name(baseName),
      Flags: flags,
      FontBBox: ttf.bbox.map((v) => Math.round(v * s)),
      ItalicAngle: ttf.italicAngle,
      Ascent: Math.round(ttf.ascent * s),
      Descent: Math.round(ttf.descent * s),
      CapHeight: Math.round(ttf.capHeight * s),
      StemV: Math.round(50 + (ttf.weightClass / 65) ** 2),
      FontFile2: ref(fontFile),
    });

    // W: [gidStart [w1 w2 …] …] для подряд идущих использованных глифов.
    const gids = [...this.used.keys()].sort((a, b) => a - b);
    const wParts = [];
    for (let i = 0; i < gids.length; ) {
      const start = gids[i];
      const widths = [];
      let j = i;
      while (j < gids.length && gids[j] === start + (j - i)) {
        widths.push(Math.round(ttf.advance(gids[j]) * s));
        j++;
      }
      wParts.push(`${start} [${widths.join(' ')}]`);
      i = j;
    }

    const cidFont = w.add({
      Type: name('Font'),
      Subtype: name('CIDFontType2'),
      BaseFont: name(baseName),
      CIDSystemInfo: { Registry: raw('(Adobe)'), Ordering: raw('(Identity)'), Supplement: 0 },
      FontDescriptor: ref(descriptor),
      DW: Math.round(ttf.advance(0) * s),
      W: raw(`[${wParts.join(' ')}]`),
      CIDToGIDMap: name('Identity'),
    });

    const toUnicode = w.addStream({}, this.#toUnicodeCMap());

    w.set(this.ref, {
      Type: name('Font'),
      Subtype: name('Type0'),
      BaseFont: name(baseName),
      Encoding: name('Identity-H'),
      DescendantFonts: [ref(cidFont)],
      ToUnicode: ref(toUnicode),
    });
  }

  #toUnicodeCMap() {
    const pairs = [...this.used.entries()]
      .filter(([gid, ch]) => gid !== 0 && ch)
      .sort((a, b) => a[0] - b[0])
      .map(([gid, ch]) => `<${gid.toString(16).padStart(4, '0').toUpperCase()}> <${utf16Hex(ch)}>`);
    const blocks = [];
    for (let i = 0; i < pairs.length; i += 100) {
      const part = pairs.slice(i, i + 100);
      blocks.push(`${part.length} beginbfchar\n${part.join('\n')}\nendbfchar`);
    }
    return [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /Adobe-Identity-UCS def',
      '/CMapType 2 def',
      '1 begincodespacerange',
      '<0000> <FFFF>',
      'endcodespacerange',
      ...blocks,
      'endcmap',
      'CMapName currentdict /CMap defineresource pop',
      'end',
      'end',
      '',
    ].join('\n');
  }
}
