// Разбор TrueType (.ttf): метрики и соответствие символ → глиф (§9).
// Читаем только нужное для встраивания CIDFontType2: head, hhea, hmtx, maxp, cmap (4 и 12), OS/2, post, name.

export class FontParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FontParseError';
  }
}

function tag(buf, off) {
  return buf.toString('latin1', off, off + 4);
}

/** Таблицы шрифта: имя → { offset, length }. */
function readTableDirectory(buf) {
  if (buf.length < 12) throw new FontParseError('файл слишком короткий для TrueType');
  const sfnt = tag(buf, 0);
  if (sfnt === 'ttcf') throw new FontParseError('коллекции шрифтов (.ttc) не поддерживаются');
  if (sfnt === 'OTTO') throw new FontParseError('шрифты OpenType/CFF (.otf) не поддерживаются, нужен .ttf');
  if (buf.readUInt32BE(0) !== 0x00010000 && sfnt !== 'true') {
    throw new FontParseError('это не TrueType-шрифт');
  }
  const numTables = buf.readUInt16BE(4);
  if (12 + numTables * 16 > buf.length) throw new FontParseError('повреждён каталог таблиц');
  const tables = new Map();
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const offset = buf.readUInt32BE(rec + 8);
    const length = buf.readUInt32BE(rec + 12);
    if (offset + length > buf.length) throw new FontParseError(`таблица ${tag(buf, rec)} выходит за пределы файла`);
    tables.set(tag(buf, rec), { offset, length });
  }
  return tables;
}

function requireTable(tables, name) {
  const t = tables.get(name);
  if (!t) throw new FontParseError(`нет обязательной таблицы ${name}`);
  return t;
}

/** Подтаблица cmap формата 4 → функция поиска глифа (BMP). */
function cmapFormat4(buf, off) {
  const segX2 = buf.readUInt16BE(off + 6);
  const segCount = segX2 / 2;
  const endOff = off + 14;
  const startOff = endOff + segX2 + 2; // + reservedPad
  const deltaOff = startOff + segX2;
  const rangeOff = deltaOff + segX2;
  const ends = new Uint16Array(segCount);
  for (let i = 0; i < segCount; i++) ends[i] = buf.readUInt16BE(endOff + i * 2);
  return (cp) => {
    if (cp > 0xffff) return 0;
    // бинарный поиск первого сегмента с end >= cp
    let lo = 0;
    let hi = segCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid] < cp) lo = mid + 1;
      else hi = mid;
    }
    const i = lo;
    if (ends[i] < cp) return 0;
    const start = buf.readUInt16BE(startOff + i * 2);
    if (cp < start) return 0;
    const delta = buf.readInt16BE(deltaOff + i * 2);
    const rangeOffset = buf.readUInt16BE(rangeOff + i * 2);
    if (rangeOffset === 0) return (cp + delta) & 0xffff;
    const glyphAddr = rangeOff + i * 2 + rangeOffset + (cp - start) * 2;
    if (glyphAddr + 2 > buf.length) return 0;
    const g = buf.readUInt16BE(glyphAddr);
    return g === 0 ? 0 : (g + delta) & 0xffff;
  };
}

/** Подтаблица cmap формата 12 → функция поиска глифа (весь Unicode). */
function cmapFormat12(buf, off) {
  const nGroups = buf.readUInt32BE(off + 12);
  const groupsOff = off + 16;
  return (cp) => {
    let lo = 0;
    let hi = nGroups - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const g = groupsOff + mid * 12;
      const start = buf.readUInt32BE(g);
      const end = buf.readUInt32BE(g + 4);
      if (cp < start) hi = mid - 1;
      else if (cp > end) lo = mid + 1;
      else return buf.readUInt32BE(g + 8) + (cp - start);
    }
    return 0;
  };
}

function readCmap(buf, table, numGlyphs) {
  const base = table.offset;
  const count = buf.readUInt16BE(base + 2);
  const subs = [];
  for (let i = 0; i < count; i++) {
    const rec = base + 4 + i * 8;
    const platform = buf.readUInt16BE(rec);
    const encoding = buf.readUInt16BE(rec + 2);
    const off = base + buf.readUInt32BE(rec + 4);
    if (off + 4 > buf.length) continue;
    subs.push({ platform, encoding, off, format: buf.readUInt16BE(off) });
  }
  // Предпочтение: Windows UCS-4 (12) → Unicode full (12) → Windows BMP (4) → Unicode BMP (4).
  const pick =
    subs.find((s) => s.platform === 3 && s.encoding === 10 && s.format === 12) ||
    subs.find((s) => s.platform === 0 && s.format === 12) ||
    subs.find((s) => s.platform === 3 && s.encoding === 1 && s.format === 4) ||
    subs.find((s) => s.platform === 0 && s.format === 4);
  if (!pick) throw new FontParseError('нет Unicode-таблицы cmap (формат 4 или 12)');
  const lookup = pick.format === 12 ? cmapFormat12(buf, pick.off) : cmapFormat4(buf, pick.off);
  const cache = new Map();
  return (cp) => {
    let g = cache.get(cp);
    if (g === undefined) {
      g = lookup(cp);
      if (!(g > 0 && g < numGlyphs)) g = 0;
      cache.set(cp, g);
    }
    return g;
  };
}

/** PostScript-имя из таблицы name (ID 6), только безопасные для PDF символы. */
function readPostScriptName(buf, tables) {
  const t = tables.get('name');
  if (!t) return null;
  const base = t.offset;
  const count = buf.readUInt16BE(base + 2);
  const strings = base + buf.readUInt16BE(base + 4);
  let found = null;
  for (let i = 0; i < count; i++) {
    const rec = base + 6 + i * 12;
    const platform = buf.readUInt16BE(rec);
    const nameId = buf.readUInt16BE(rec + 6);
    if (nameId !== 6) continue;
    const len = buf.readUInt16BE(rec + 8);
    const off = strings + buf.readUInt16BE(rec + 10);
    if (off + len > buf.length) continue;
    let s;
    if (platform === 3 || platform === 0) {
      s = '';
      for (let j = 0; j + 1 < len; j += 2) s += String.fromCharCode(buf.readUInt16BE(off + j));
    } else {
      s = buf.toString('latin1', off, off + len);
    }
    found = s;
    if (platform === 3) break;
  }
  if (!found) return null;
  const clean = found.replace(/[^A-Za-z0-9+\-_.]/g, '').slice(0, 63);
  return clean || null;
}

/**
 * Разбирает TrueType-шрифт.
 * Возвращает { data, unitsPerEm, numGlyphs, ascent, descent, capHeight, bbox, italicAngle,
 *              isFixedPitch, weightClass, postScriptName, glyphId(cp), advance(gid) }.
 * Все метрики — в единицах шрифта (unitsPerEm).
 */
export function parseTrueType(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const tables = readTableDirectory(buf);

  const head = requireTable(tables, 'head');
  const unitsPerEm = buf.readUInt16BE(head.offset + 18);
  if (!unitsPerEm) throw new FontParseError('unitsPerEm = 0');
  const bbox = [
    buf.readInt16BE(head.offset + 36),
    buf.readInt16BE(head.offset + 38),
    buf.readInt16BE(head.offset + 40),
    buf.readInt16BE(head.offset + 42),
  ];
  const macStyle = buf.readUInt16BE(head.offset + 44);

  const maxp = requireTable(tables, 'maxp');
  const numGlyphs = buf.readUInt16BE(maxp.offset + 4);

  const hhea = requireTable(tables, 'hhea');
  let ascent = buf.readInt16BE(hhea.offset + 4);
  let descent = buf.readInt16BE(hhea.offset + 6);
  const numberOfHMetrics = buf.readUInt16BE(hhea.offset + 34);
  if (!numberOfHMetrics) throw new FontParseError('numberOfHMetrics = 0');

  const hmtx = requireTable(tables, 'hmtx');
  if (hmtx.length < numberOfHMetrics * 4) throw new FontParseError('таблица hmtx короче ожидаемого');
  const advances = new Uint16Array(numberOfHMetrics);
  for (let i = 0; i < numberOfHMetrics; i++) advances[i] = buf.readUInt16BE(hmtx.offset + i * 4);
  const lastAdvance = advances[numberOfHMetrics - 1];

  let capHeight = null;
  let weightClass = macStyle & 1 ? 700 : 400;
  const os2 = tables.get('OS/2');
  if (os2 && os2.length >= 78) {
    const version = buf.readUInt16BE(os2.offset);
    weightClass = buf.readUInt16BE(os2.offset + 4) || weightClass;
    const typoAscender = buf.readInt16BE(os2.offset + 68);
    const typoDescender = buf.readInt16BE(os2.offset + 70);
    // Для PDF берём типографские метрики, если они осмысленны, иначе — hhea.
    if (typoAscender > 0 && typoDescender < 0) {
      ascent = typoAscender;
      descent = typoDescender;
    }
    if (version >= 2 && os2.length >= 90) capHeight = buf.readInt16BE(os2.offset + 88) || null;
  }
  if (!capHeight) capHeight = Math.round(ascent * 0.7);

  let italicAngle = 0;
  let isFixedPitch = false;
  const post = tables.get('post');
  if (post && post.length >= 16) {
    italicAngle = buf.readInt32BE(post.offset + 4) / 65536;
    isFixedPitch = buf.readUInt32BE(post.offset + 12) !== 0;
  }

  const glyphId = readCmap(buf, requireTable(tables, 'cmap'), numGlyphs);
  const advance = (gid) => (gid < numberOfHMetrics ? advances[gid] : lastAdvance);

  return {
    data: buf,
    unitsPerEm,
    numGlyphs,
    ascent,
    descent,
    capHeight,
    bbox,
    italicAngle,
    isFixedPitch,
    weightClass,
    postScriptName: readPostScriptName(buf, tables),
    glyphId,
    advance,
  };
}
