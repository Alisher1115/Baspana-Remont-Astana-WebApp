// PDF-отчёт по объекту: заголовки ответа, права, структура файла (xref), шрифты, JPEG, язык, фото чеков.
// Контракт: docs/SPEC.md (v2) §6 «Объекты», §9, §10, §11 (pdfFonts).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  start,
  seedUsers,
  devLogin,
  createObject,
  addEntry,
  uploadPhoto,
  logoJpeg,
  jpegVariant,
  findPdfFonts,
  assertError,
  assertSecurityHeaders,
  normSpaces,
  LOGO_PDF_PATH,
} from './helpers.js';

const FONTS = findPdfFonts();
const SKIP = FONTS ? false : 'на машине нет TrueType-шрифта из списка §9 (DejaVu Sans / Arial) — PDF-тесты пропущены';
const KAZAKH_LETTERS = /[әғқңөұүһіӘҒҚҢӨҰҮҺІ]/u;

// ---------------------------------------------------------------------------
// Мини-разбор PDF (только то, что нужно для проверок)
// ---------------------------------------------------------------------------

function parsePdf(buf) {
  const s = buf.toString('latin1');
  assert.ok(s.startsWith('%PDF-'), `файл начинается с %PDF-: ${JSON.stringify(s.slice(0, 12))}`);
  assert.match(s, /%%EOF(\r\n|\r|\n)?$/, 'файл заканчивается %%EOF');
  const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(s);
  assert.ok(m, 'есть startxref');
  const xrefOff = Number(m[1]);
  assert.equal(s.slice(xrefOff, xrefOff + 4), 'xref', 'startxref указывает на таблицу xref');
  const trailerIdx = s.indexOf('trailer', xrefOff);
  assert.ok(trailerIdx > xrefOff, 'есть trailer');
  const tokens = s.slice(xrefOff + 4, trailerIdx).trim().split(/\s+/);
  const offsets = new Map();
  let i = 0;
  let sawZero = false;
  while (i < tokens.length) {
    const first = Number(tokens[i++]);
    const count = Number(tokens[i++]);
    assert.ok(Number.isInteger(first) && Number.isInteger(count), 'заголовок подраздела xref');
    for (let k = 0; k < count; k++) {
      const off = tokens[i++];
      const gen = tokens[i++];
      const type = tokens[i++];
      assert.match(off, /^\d{10}$/, 'смещение в xref — 10 цифр');
      assert.match(gen, /^\d{5}$/, 'поколение в xref — 5 цифр');
      assert.ok(type === 'n' || type === 'f', `тип записи xref: ${type}`);
      if (first + k === 0) {
        sawZero = true;
        assert.equal(type, 'f', 'объект 0 — свободный');
      }
      if (type === 'n') offsets.set(first + k, { off: Number(off), gen: Number(gen) });
    }
  }
  assert.ok(sawZero, 'в xref есть объект 0');
  const trailer = s.slice(trailerIdx, m.index);
  return { buf, s, offsets, trailer };
}

function objectsOf(pdf) {
  const { s, buf, offsets } = pdf;
  const objs = new Map();
  for (const [num, { off, gen }] of offsets) {
    const head = `${num} ${gen} obj`;
    const start = off;
    const bodyStart = start + head.length;
    const endobj = s.indexOf('endobj', bodyStart);
    const streamKw = s.indexOf('stream', bodyStart);
    if (streamKw !== -1 && streamKw < endobj) {
      objs.set(num, { num, dict: s.slice(bodyStart, streamKw), streamKw });
    } else {
      objs.set(num, { num, dict: s.slice(bodyStart, endobj), body: s.slice(bodyStart, endobj).trim() });
    }
  }
  // длины потоков (в т. ч. косвенные /Length N 0 R)
  for (const o of objs.values()) {
    if (o.streamKw === undefined) continue;
    const lm = /\/Length\s+(\d+)(?:\s+(\d+)\s+R)?/.exec(o.dict);
    assert.ok(lm, `у потока ${o.num} есть /Length`);
    let len = Number(lm[1]);
    if (lm[2] !== undefined) len = Number(objs.get(len).body);
    let dataStart = o.streamKw + 'stream'.length;
    if (s[dataStart] === '\r') dataStart++;
    if (s[dataStart] === '\n') dataStart++;
    o.raw = buf.subarray(dataStart, dataStart + len);
    assert.match(s.slice(dataStart + len, dataStart + len + 12), /^\s*endstream/, `/Length потока ${o.num} точный`);
    o.data = /\/Filter\s*\[?\s*\/FlateDecode/.test(o.dict) ? zlib.inflateSync(o.raw) : o.raw;
  }
  return objs;
}

const isPage = (o) => /\/Type\s*\/Page(?![A-Za-z])/.test(o.dict);
const isImage = (o) => /\/Subtype\s*\/Image\b/.test(o.dict);

function utf16(hex) {
  const units = [];
  for (let i = 0; i < hex.length; i += 4) units.push(parseInt(hex.slice(i, i + 4), 16));
  return units;
}

function parseCMap(text) {
  const map = new Map();
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) map.set(parseInt(m[1], 16), String.fromCharCode(...utf16(m[2])));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      if (m[3] !== undefined) {
        const base = utf16(m[3]);
        for (let c = lo; c <= hi; c++) {
          const u = base.slice();
          u[u.length - 1] += c - lo;
          map.set(c, String.fromCharCode(...u));
        }
      } else {
        const arr = [...m[4].matchAll(/<([0-9A-Fa-f]*)>/g)].map((x) => String.fromCharCode(...utf16(x[1])));
        for (let c = lo; c <= hi; c++) map.set(c, arr[c - lo] ?? '');
      }
    }
  }
  return map;
}

function literalBytes(str) {
  const esc = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch !== '\\') {
      out.push(ch.charCodeAt(0) & 0xff);
      continue;
    }
    const n = str[++i];
    if (n in esc) out.push(esc[n]);
    else if (/[0-7]/.test(n)) {
      let o = n;
      while (o.length < 3 && /[0-7]/.test(str[i + 1])) o += str[++i];
      out.push(parseInt(o, 8) & 0xff);
    } else if (n === '\r') {
      if (str[i + 1] === '\n') i++;
    } else if (n !== '\n') out.push(n.charCodeAt(0) & 0xff);
  }
  return Buffer.from(out);
}

const hexBytes = (h) => Buffer.from(h.replace(/\s+/g, '').padEnd(Math.ceil(h.replace(/\s+/g, '').length / 2) * 2, '0'), 'hex');

/** Байтовые строки, показанные операторами Tj / TJ. */
function shownStrings(content) {
  const out = [];
  const re = /\[((?:[^\]\\]|\\[\s\S])*)\]\s*TJ|<([0-9A-Fa-f\s]*)>\s*Tj|\(((?:[^()\\]|\\[\s\S])*)\)\s*Tj/g;
  for (const m of content.matchAll(re)) {
    if (m[1] !== undefined) {
      const parts = [];
      for (const p of m[1].matchAll(/<([0-9A-Fa-f\s]*)>|\(((?:[^()\\]|\\[\s\S])*)\)/g)) {
        parts.push(p[1] !== undefined ? hexBytes(p[1]) : literalBytes(p[2]));
      }
      out.push(Buffer.concat(parts));
    } else if (m[2] !== undefined) out.push(hexBytes(m[2]));
    else out.push(literalBytes(m[3]));
  }
  return out;
}

/** Полный разбор: страницы, картинки, текст (через ToUnicode, Identity-H — 2 байта на глиф). */
function analyze(buf) {
  const pdf = parsePdf(buf);
  const objs = objectsOf(pdf);
  const all = [...objs.values()];
  const cmaps = all.filter((o) => o.data && o.data.toString('latin1').includes('begincmap')).map((o) => parseCMap(o.data.toString('latin1')));
  const contents = all.filter((o) => o.data && !isImage(o) && !/\/Length1\b/.test(o.dict) && !o.data.toString('latin1').includes('begincmap'));
  const strings = contents.flatMap((o) => shownStrings(o.data.toString('latin1')));
  const texts = cmaps.map((map) =>
    strings
      .map((b) => {
        let t = '';
        for (let i = 0; i + 1 < b.length; i += 2) t += map.get((b[i] << 8) | b[i + 1]) ?? '�';
        return normSpaces(t);
      })
      .join('\n'),
  );
  return {
    pdf,
    objs,
    pages: all.filter(isPage),
    images: all.filter(isImage),
    contents,
    texts,
    text: texts.join('\n'),
    count: (word) => Math.max(0, ...texts.map((t) => t.split(word).length - 1)),
  };
}

// ---------------------------------------------------------------------------

describe('PDF-отчёт (§9)', () => {
  let ctx;
  let u;
  let obj;
  let kk;
  let kkCookie;
  let kkObj;
  let photos;

  before(async () => {
    if (!FONTS) return;
    ctx = await start({ devLogin: true });
    u = await seedUsers(ctx);
    obj = await createObject(ctx, u.adminCookie, { title: 'Highvill Ishim, kv. 12', address: 'Astana, Esil district', clientId: u.c1.id });
    await addEntry(ctx, u.adminCookie, obj.id, { kind: 'income', amount: 2_500_000, date: '2026-12-01', description: 'Prepayment' });
    const dry = await addEntry(ctx, u.adminCookie, obj.id, { kind: 'expense', amount: 1_000_000, date: '2026-12-05', description: 'Dry mix' });
    await addEntry(ctx, u.adminCookie, obj.id, { kind: 'expense', amount: 300_000, date: '2026-12-06', description: 'Tiles' });
    photos = [jpegVariant('pdf-photo-1'), jpegVariant('pdf-photo-2')];
    for (const p of photos) {
      const r = await uploadPhoto(ctx, dry.entry.id, p, { cookie: u.adminCookie });
      assert.equal(r.status, 201, r.text);
    }
    kk = ctx.app.createUser({ role: 'client', name: 'Erlan', email: 'erlan@example.com', lang: 'kk' });
    kkCookie = await devLogin(ctx, kk.id);
    kkObj = await createObject(ctx, u.adminCookie, { title: 'Nursaya 5', clientId: kk.id });
    await addEntry(ctx, u.adminCookie, kkObj.id, { kind: 'income', amount: 700_000, date: '2026-12-02', description: 'Advance' });
    await addEntry(ctx, u.adminCookie, kkObj.id, { kind: 'expense', amount: 200_000, date: '2026-12-03', description: 'Paint' });
  });
  after(async () => {
    if (ctx) await ctx.close();
  });

  const getPdf = async (id, cookie, query = '') => {
    const res = await fetch(`${ctx.base}/api/objects/${id}/report.pdf${query}`, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
    const buffer = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buffer, text: buffer.toString('utf8') };
  };
  const okPdf = async (id, cookie, query) => {
    const r = await getPdf(id, cookie, query);
    assert.equal(r.status, 200, `PDF: ${r.status} ${r.text.slice(0, 300)}`);
    return r;
  };

  it('admin: application/pdf, Content-Disposition attachment с именем файла, no-store, заголовки безопасности', { skip: SKIP }, async () => {
    const r = await okPdf(obj.id, u.adminCookie);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    const cd = r.headers.get('content-disposition') || '';
    assert.match(cd, new RegExp(`^attachment;\\s*filename="report-${obj.id}-\\d{4}-\\d{2}-\\d{2}\\.pdf"`), `Content-Disposition: ${cd}`);
    assert.match(cd, /filename\*=UTF-8''[^\s;]+/, `filename* в UTF-8: ${cd}`);
    assert.match(r.headers.get('cache-control') || '', /no-store/);
    assertSecurityHeaders(r.headers, 'PDF');
    assert.ok(r.buffer.subarray(0, 5).equals(Buffer.from('%PDF-')));
  });

  it('структура: %PDF-, %%EOF, каждое смещение xref указывает на «<n> 0 obj», trailer с /Root и /Size', { skip: SKIP }, async () => {
    const r = await okPdf(obj.id, u.adminCookie);
    const pdf = parsePdf(r.buffer);
    assert.ok(pdf.offsets.size >= 5, 'в xref есть объекты');
    for (const [num, { off, gen }] of pdf.offsets) {
      assert.equal(gen, 0, `поколение объекта ${num}`);
      assert.equal(pdf.s.slice(off, off + `${num} 0 obj`.length), `${num} 0 obj`, `смещение объекта ${num} в xref`);
    }
    const size = Number(/\/Size\s+(\d+)/.exec(pdf.trailer)?.[1]);
    assert.equal(size, Math.max(...pdf.offsets.keys()) + 1, 'trailer /Size');
    const root = /\/Root\s+(\d+)\s+0\s+R/.exec(pdf.trailer);
    assert.ok(root, 'trailer /Root');
    const objs = objectsOf(pdf);
    assert.match(objs.get(Number(root[1])).dict, /\/Type\s*\/Catalog/, '/Root → /Catalog');
  });

  it('шрифты: Type0 + CIDFontType2, Identity-H, FontFile2 (TTF целиком), ToUnicode, W', { skip: SKIP }, async () => {
    const r = await okPdf(obj.id, u.adminCookie);
    const a = analyze(r.buffer);
    const s = a.pdf.s;
    for (const k of ['/FontFile2', '/ToUnicode', '/Identity-H', '/CIDFontType2', '/Type0', '/W']) assert.ok(s.includes(k), `есть ${k}`);
    assert.match(s, /\/CIDToGIDMap\s*\/Identity/);
    const fontFiles = [...a.objs.values()].filter((o) => o.data && /\/Length1\b/.test(o.dict));
    assert.ok(fontFiles.length >= 1, 'поток шрифта (с /Length1)');
    for (const f of fontFiles) assert.match(f.dict, /\/Filter\s*\[?\s*\/FlateDecode/, 'шрифт сжат FlateDecode');
    const sizes = new Set([fs.statSync(FONTS.regular).size, fs.statSync(FONTS.bold).size]);
    assert.ok(fontFiles.some((f) => sizes.has(f.data.length)), 'TTF встроен целиком (размер после распаковки = размер файла)');
    assert.ok(a.texts.length >= 1, 'есть ToUnicode CMap');
  });

  it('логотип: JPEG встроен как есть (DCTDecode), 707×158', { skip: SKIP }, async () => {
    const r = await okPdf(obj.id, u.adminCookie);
    const a = analyze(r.buffer);
    const logo = a.images.find((o) => o.raw.equals(logoJpeg()));
    assert.ok(logo, 'байты server/assets/logo-pdf.jpg встроены без изменений');
    assert.match(logo.dict, /\/Filter\s*\/DCTDecode/);
    assert.match(logo.dict, /\/Width\s+707\b/);
    assert.match(logo.dict, /\/Height\s+158\b/);
  });

  it('страницы: A4 портрет, /Count = числу /Type /Page; на каждой странице есть содержимое', { skip: SKIP }, async () => {
    const r = await okPdf(obj.id, u.adminCookie);
    const a = analyze(r.buffer);
    assert.ok(a.pages.length >= 1, 'хотя бы одна страница');
    const pagesRoot = [...a.objs.values()].find((o) => /\/Type\s*\/Pages\b/.test(o.dict));
    assert.ok(pagesRoot, 'объект /Type /Pages');
    assert.equal(Number(/\/Count\s+(\d+)/.exec(pagesRoot.dict)?.[1]), a.pages.length, '/Count = числу страниц');
    const box = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(a.pdf.s);
    assert.ok(box, '/MediaBox');
    assert.ok(Math.abs(Number(box[3]) - 595.28) < 1 && Math.abs(Number(box[4]) - 841.89) < 1, `A4 портрет: ${box[0]}`);
    for (const p of a.pages) assert.match(p.dict, /\/Contents\s/, 'у страницы есть /Contents');
  });

  it('язык ru: заголовки, уравнение, таблицы, колонтитул; данные; без казахских букв', { skip: SKIP }, async () => {
    const r = await okPdf(obj.id, u.adminCookie, '?lang=ru');
    const a = analyze(r.buffer);
    for (const w of ['Отчёт по объекту', 'Доходы', 'Расходы', 'Внесено', 'Потрачено', 'Остаток', 'Дата', 'Описание', 'Сумма']) {
      assert.ok(a.text.includes(w), `в PDF есть «${w}»`);
    }
    assert.match(a.text, /стр\. 1 из \d+/, 'колонтитул «стр. N из M»');
    assert.ok(a.text.includes('Baspana Remont Astana'));
    for (const w of ['Highvill Ishim, kv. 12', 'Astana, Esil district', 'Айгерим', 'Prepayment', 'Dry mix', 'Tiles']) {
      assert.ok(a.text.includes(w), `данные: «${w}»`);
    }
    for (const w of ['2 500 000', '1 300 000', '1 200 000', '01.12.2026', '05.12.2026']) assert.ok(a.text.includes(w), `число/дата «${w}» (§3)`);
    assert.doesNotMatch(a.text, KAZAKH_LETTERS, 'в русском отчёте нет казахского текста');
  });

  it('цвета логотипа: золотая плашка остатка #E5B352 и бордовые суммы расходов #7A1C25', { skip: SKIP }, async () => {
    const r = await okPdf(obj.id, u.adminCookie);
    const a = analyze(r.buffer);
    const rgb = a.contents.flatMap((o) =>
      [...o.data.toString('latin1').matchAll(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+(rg|RG)\b/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]),
    );
    const near = (hex) => {
      const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      return rgb.some((c) => c.every((v, i) => Math.abs(v - want[i]) < 0.01));
    };
    assert.ok(near('#E5B352'), 'золотой #E5B352');
    assert.ok(near('#7A1C25'), 'бордовый #7A1C25');
    assert.ok(!near('#A3464F'), 'прежнего пыльно-красного #A3464F больше нет');
  });

  it('lang=kk: термины из глоссария §10', { skip: SKIP }, async () => {
    const r = await okPdf(obj.id, u.adminCookie, '?lang=kk');
    const a = analyze(r.buffer);
    for (const w of ['Кірістер', 'Шығыстар', 'Төленді', 'Жұмсалды', 'Қалдық']) assert.ok(a.text.includes(w), `в PDF есть «${w}»`);
    assert.ok(!a.text.includes('Доходы') && !a.text.includes('Остаток'), 'русских заголовков нет');
    const cd = r.headers.get('content-disposition') || '';
    assert.match(cd, /^attachment;\s*filename="report-\d+-\d{4}-\d{2}-\d{2}\.pdf"/);
  });

  it('язык по умолчанию — язык пользователя (клиент kk без ?lang)', { skip: SKIP }, async () => {
    const r = await okPdf(kkObj.id, kkCookie);
    const a = analyze(r.buffer);
    assert.ok(a.text.includes('Кірістер'), 'казахский отчёт');
    assert.ok(a.text.includes('Advance') && a.text.includes('Paint'));
    const ru = analyze((await okPdf(kkObj.id, kkCookie, '?lang=ru')).buffer);
    assert.ok(ru.text.includes('Доходы'), '?lang=ru важнее языка пользователя');
  });

  it('photos=1: фото чеков встроены как есть — минимум на 2 картинки больше, чем photos=0', { skip: SKIP }, async () => {
    const without = analyze((await okPdf(obj.id, u.adminCookie, '?photos=0')).buffer);
    const def = analyze((await okPdf(obj.id, u.adminCookie)).buffer);
    const withPhotos = analyze((await okPdf(obj.id, u.adminCookie, '?photos=1')).buffer);
    assert.equal(def.images.length, without.images.length, 'по умолчанию photos=0');
    assert.ok(
      withPhotos.images.length - without.images.length >= 2,
      `картинок: photos=0 → ${without.images.length}, photos=1 → ${withPhotos.images.length}`,
    );
    for (const p of photos) {
      const img = withPhotos.images.find((o) => o.raw.equals(p));
      assert.ok(img, 'фото чека встроено без перекодирования (DCTDecode)');
      assert.match(img.dict, /\/Filter\s*\/DCTDecode/);
      assert.match(img.dict, /\/Width\s+707\b/);
      assert.match(img.dict, /\/Height\s+158\b/);
      assert.ok(!without.images.some((o) => o.raw.equals(p)), 'без photos=1 фото не встраиваются');
    }
    assert.ok(withPhotos.pages.length > without.pages.length, 'приложение с фото — на отдельных страницах');
    assert.ok(withPhotos.text.includes('Фото чеков'), 'заголовок приложения «Фото чеков»');
    // xref валиден и в отчёте с фото
    for (const [num, { off }] of withPhotos.pdf.offsets) assert.ok(withPhotos.pdf.s.startsWith(`${num} 0 obj`, off), `объект ${num}`);
  });

  it('клиент-владелец получает PDF; другой клиент → 404; без входа → 401; нет объекта → 404', { skip: SKIP }, async () => {
    const own = await okPdf(obj.id, u.c1Cookie);
    assert.equal(own.headers.get('content-type'), 'application/pdf');
    assert.match(own.headers.get('content-disposition') || '', /^attachment/);
    const foreign = await getPdf(obj.id, u.c2Cookie);
    assert.equal(foreign.status, 404);
    assert.equal(JSON.parse(foreign.text).code, 'not_found');
    const kkForeign = await getPdf(obj.id, kkCookie);
    assert.equal(kkForeign.status, 404);
    const anon = await getPdf(obj.id);
    assert.equal(anon.status, 401);
    assert.equal(JSON.parse(anon.text).code, 'unauthorized');
    const missing = await getPdf(999999, u.adminCookie);
    assert.equal(missing.status, 404);
  });

  it('много записей: разрыв страниц, повтор шапки таблицы, «стр. N из M», корректный xref', { skip: SKIP }, async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Long report', clientId: u.c1.id });
    await addEntry(ctx, u.adminCookie, o.id, { kind: 'income', amount: 9_000_000, date: '2026-01-01', description: 'Prepayment' });
    const long = 'Materials and delivery, long description to wrap: '.repeat(4).trim();
    for (let i = 1; i <= 70; i++) {
      const day = String((i % 28) + 1).padStart(2, '0');
      await addEntry(ctx, u.adminCookie, o.id, { kind: 'expense', amount: 1000 + i, date: `2026-02-${day}`, description: `${i}. ${long}` });
    }
    const r = await okPdf(o.id, u.adminCookie, '?lang=ru');
    const a = analyze(r.buffer);
    assert.ok(a.pages.length >= 2, `страниц: ${a.pages.length}`);
    for (const [num, { off }] of a.pdf.offsets) assert.ok(a.pdf.s.startsWith(`${num} 0 obj`, off), `объект ${num}`);
    assert.match(a.text, new RegExp(`стр\\. ${a.pages.length} из ${a.pages.length}`), 'колонтитул последней страницы');
    assert.ok(a.count('Описание') >= 3, `шапка таблицы повторяется на новой странице (найдено ${a.count('Описание')})`);
  });
});

describe('PDF без шрифта (§9)', () => {
  it('pdfFonts с несуществующим файлом → 503 pdf_font_missing', async (t) => {
    const missing = path.join(os.tmpdir(), `baspana-no-such-font-${process.pid}.ttf`);
    const ctx = await start({ devLogin: true, pdfFonts: { regular: missing } });
    t.after(ctx.close);
    const u = await seedUsers(ctx);
    const o = await createObject(ctx, u.adminCookie, { title: 'Квартира', clientId: u.c1.id });
    const r = await ctx.api('GET', `/api/objects/${o.id}/report.pdf`, undefined, { cookie: u.adminCookie });
    assertError(r, 503, 'pdf_font_missing');
    assertSecurityHeaders(r.headers, '503');
  });
});

describe('имя файла PDF (§9)', () => {
  it('filename* — на языке отчёта, кавычки «» убраны без лишних пробелов; дата — по времени Астаны (UTC+5)', async () => {
    const { localizedFileName, localDateString } = await import('../server/routes/report.js');
    assert.equal(localizedFileName('ru', 'ЖК «Есиль Парк», кв. 87', '2026-12-18'), 'Отчёт по объекту ЖК Есиль Парк, кв. 87 2026-12-18.pdf');
    assert.equal(localizedFileName('kk', 'a/b:c', '2026-12-18'), 'Нысан бойынша есеп a b c 2026-12-18.pdf');
    // 20:30 UTC 17.12 = 01:30 18.12 в Астане — та же дата, что «Жасалған күні» внутри PDF.
    assert.equal(localDateString(new Date('2026-12-17T20:30:00Z')), '2026-12-18');
    assert.equal(localDateString(new Date('2026-12-18T18:59:00Z')), '2026-12-18');
  });
});

// ---------------------------------------------------------------------------
describe('PDF: защита сервера от потока отчётов', () => {
  it('один отчёт одновременно на пользователя и не больше limit за окно (createReportGuard)', async () => {
    const { createReportGuard, REPORT_RATE } = await import('../server/routes/report.js');
    assert.ok(REPORT_RATE.limit >= 10 && REPORT_RATE.limit <= 60, `лимит ${REPORT_RATE.limit}`);
    const g = createReportGuard({ limit: 3, windowMs: 60_000 });
    const a = g.enter(1, 0);
    assert.equal(a.ok, true);
    const busy = g.enter(1, 1);
    assert.equal(busy.ok, false, 'второй отчёт, пока первый ещё собирается');
    assert.ok(busy.retryAfter >= 1);
    const other = g.enter(2, 1);
    assert.equal(other.ok, true, 'другой пользователь не ждёт');
    other.release();
    a.release();
    a.release(); // повторный release безопасен
    const b = g.enter(1, 2);
    assert.equal(b.ok, true, 'после завершения — снова можно');
    b.release();
    const c = g.enter(1, 3);
    c.release();
    const d = g.enter(1, 4);
    assert.equal(d.ok, false, 'больше limit за окно');
    assert.ok(d.retryAfter > 0);
    const e = g.enter(1, 60_001);
    assert.equal(e.ok, true, 'в новом окне — снова можно');
    e.release();
  });

  it('сверх лимита PDF-запросов одного пользователя → 429 too_many с Retry-After; другой пользователь не затронут', async (t) => {
    const { REPORT_RATE } = await import('../server/routes/report.js');
    // Без шрифта отчёт не собирается (503) — проверяется только счётчик, быстро и на любой машине.
    const missing = path.join(os.tmpdir(), `baspana-no-such-font-${process.pid}.ttf`);
    const ctx = await start({ devLogin: true, pdfFonts: { regular: missing }, logger: { ...console, error() {}, warn() {} } });
    t.after(ctx.close);
    const u = await seedUsers(ctx);
    const o = await createObject(ctx, u.adminCookie, { title: 'Квартира', clientId: u.c1.id });
    const url = `/api/objects/${o.id}/report.pdf`;
    for (let i = 1; i <= REPORT_RATE.limit; i++) {
      const r = await ctx.api('GET', url, undefined, { cookie: u.c1Cookie });
      assert.notEqual(r.status, 429, `запрос ${i}`);
    }
    const r = await ctx.api('GET', url, undefined, { cookie: u.c1Cookie });
    assertError(r, 429, 'too_many');
    assert.ok(Number(r.headers.get('retry-after')) > 0, 'Retry-After');
    assertSecurityHeaders(r.headers, '429');
    const admin = await ctx.api('GET', url, undefined, { cookie: u.adminCookie });
    assert.notEqual(admin.status, 429, 'у владельца свой счётчик');
  });

  it('loadReportPhotos: фото читаются заранее; сверх общего объёма — skipped; нет файла — missing', async (t) => {
    const { loadReportPhotos, MAX_REPORT_PHOTO_BYTES } = await import('../server/pdf/report.js');
    assert.ok(MAX_REPORT_PHOTO_BYTES >= 20 * 1024 * 1024 && MAX_REPORT_PHOTO_BYTES <= 200 * 1024 * 1024);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baspana-pdf-photos-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const write = (name, bytes) => {
      const p = path.join(dir, name);
      fs.writeFileSync(p, bytes);
      return { path: p, size: bytes.length };
    };
    const [b1, b2, b3] = ['a', 'b', 'c'].map((x) => jpegVariant(`budget-${x}`));
    const p1 = write('1.jpg', b1);
    const lost = { path: path.join(dir, 'lost.jpg'), size: 100 };
    const p2 = write('2.jpg', b2);
    const p3 = write('3.jpg', b3);
    const income = write('4.jpg', jpegVariant('budget-income'));
    const entries = [
      { id: 2, kind: 'expense', date: '2026-12-01', photos: [p2, p3] },
      { id: 3, kind: 'income', date: '2026-12-09', photos: [income] },
      { id: 1, kind: 'expense', date: '2026-12-05', photos: [p1, lost] },
    ];
    const missed = [];
    const stats = await loadReportPhotos(entries, { maxBytes: b1.length + b2.length + 10, onMissing: (p) => missed.push(p.path) });
    // порядок приложения: расходы по дате убыв. (1, затем 2), потом доходы
    assert.ok(p1.data.equals(b1));
    assert.equal(lost.missing, true);
    assert.ok(p2.data.equals(b2));
    assert.equal(p3.skipped, true);
    assert.equal(p3.data, undefined, 'сверх объёма файл не читается');
    assert.equal(income.skipped, true, 'после превышения объёма — все следующие');
    assert.deepEqual(stats, { loaded: 2, missing: 1, skipped: 2 });
    assert.deepEqual(missed, [lost.path]);
  });

  it('сверх общего объёма фото — заглушка «не вошло в отчёт» вместо картинки', { skip: SKIP }, async (t) => {
    const { loadReportPhotos, renderObjectReport } = await import('../server/pdf/report.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baspana-pdf-skip-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const bytes = [jpegVariant('skip-1'), jpegVariant('skip-2')];
    const photos = bytes.map((b, i) => {
      const p = path.join(dir, `${i}.jpg`);
      fs.writeFileSync(p, b);
      return { path: p, size: b.length };
    });
    const entries = [{ id: 1, kind: 'expense', amount: 5000, date: '2026-12-05', description: 'Tiles', photos }];
    await loadReportPhotos(entries, { maxBytes: bytes[0].length + 1 });
    const buf = renderObjectReport({
      lang: 'ru',
      object: { id: 1, title: 'Test', address: '', clientName: null, totals: { income: 0, expense: 5000, balance: -5000 } },
      entries,
      includePhotos: true,
      generatedAt: new Date('2026-12-18T10:00:00Z'),
      fonts: FONTS,
      logoPath: LOGO_PDF_PATH,
    });
    const a = analyze(buf);
    assert.ok(a.text.includes('Фото не вошло в отчёт'), 'заглушка для фото сверх объёма');
    assert.ok(a.images.some((o) => o.raw.equals(bytes[0])), 'первое фото встроено');
    assert.ok(!a.images.some((o) => o.raw.equals(bytes[1])), 'второе — нет');
  });
});

describe('PDF: те же числа, что в кабинете', () => {
  let ctx;
  let u;
  const warnings = [];
  before(async () => {
    if (!FONTS) return;
    ctx = await start({ devLogin: true, logger: { ...console, warn: (...a) => warnings.push(a.join(' ')) } });
    u = await seedUsers(ctx);
  });
  after(async () => {
    if (ctx) await ctx.close();
  });
  const pdfOf = async (id, query) => {
    const r = await ctx.api('GET', `/api/objects/${id}/report.pdf${query}`, undefined, { cookie: u.adminCookie });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    return analyze(r.buffer);
  };

  it('подпись «Потрачено N %» как в кабинете: 99 %, пока остаток положительный; «меньше 1 %» при маленьком расходе', async () => {
    const { spentShare } = await import('../server/pdf/report.js');
    assert.deepEqual(spentShare(1_000_000, 999_000), { key: 'pdf.spentShare', percent: 99 });
    assert.deepEqual(spentShare(1_000_000, 1_000), { key: 'pdf.spentLess' });
    assert.deepEqual(spentShare(1_000_000, 0), { key: 'pdf.spentShare', percent: 0 });
    assert.deepEqual(spentShare(2_500_000, 1_000_000), { key: 'pdf.spentShare', percent: 40 });
    assert.deepEqual(spentShare(1_000_000, 1_000_000), { key: 'pdf.spentShare', percent: 100 });
  });

  it('в PDF: «Потрачено 99 %» вместо 100 % и «меньше 1 %» вместо 0 %', { skip: SKIP }, async () => {
    const almost = await createObject(ctx, u.adminCookie, { title: 'Almost all', clientId: u.c1.id });
    await addEntry(ctx, u.adminCookie, almost.id, { kind: 'income', amount: 1_000_000, date: '2026-12-01', description: 'Prepayment' });
    await addEntry(ctx, u.adminCookie, almost.id, { kind: 'expense', amount: 999_000, date: '2026-12-02', description: 'Materials' });
    const a = await pdfOf(almost.id, '?lang=ru');
    assert.ok(a.text.includes('Потрачено 99 % внесённых денег'), 'остаток 1 000 ₸ — 99 %');
    assert.ok(!a.text.includes('Потрачено 100 %'), 'не 100 % без перерасхода');

    const little = await createObject(ctx, u.adminCookie, { title: 'Little', clientId: u.c1.id });
    await addEntry(ctx, u.adminCookie, little.id, { kind: 'income', amount: 1_000_000, date: '2026-12-01', description: 'Prepayment' });
    await addEntry(ctx, u.adminCookie, little.id, { kind: 'expense', amount: 1_000, date: '2026-12-02', description: 'Delivery' });
    const b = await pdfOf(little.id, '?lang=ru');
    assert.ok(b.text.includes('Потрачено меньше 1 % внесённых денег'));
    assert.ok(!b.text.includes('Потрачено 0 %'));
    const k = await pdfOf(little.id, '?lang=kk');
    assert.ok(k.text.includes('1 пайызынан азы жұмсалды'), 'то же на казахском');
  });

  it('нет файла фото: в таблице то же число фото, что в кабинете; в приложении — «Фото недоступно»', { skip: SKIP }, async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Lost file', clientId: u.c1.id });
    const { entry } = await addEntry(ctx, u.adminCookie, o.id, { kind: 'expense', amount: 77_000, date: '2026-12-03', description: 'Tiles' });
    const ids = [];
    for (const tag of ['lost-1', 'lost-2', 'lost-3']) {
      const r = await uploadPhoto(ctx, entry.id, jpegVariant(tag), { cookie: u.adminCookie });
      assert.equal(r.status, 201, r.text);
      ids.push(r.body.attachment.id);
    }
    const row = ctx.db.prepare('SELECT file_name FROM attachments WHERE id = ?').get(ids[1]);
    fs.rmSync(path.join(ctx.uploadDir, row.file_name));
    const view = await ctx.api('GET', `/api/objects/${o.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(view.body.entries[0].attachments.length, 3, 'в кабинете — 3 фото');

    const without = await pdfOf(o.id, '?lang=ru&photos=0');
    assert.ok(without.text.split('\n').includes('3'), 'колонка «Фото» в PDF — тоже 3');
    const withPhotos = await pdfOf(o.id, '?lang=ru&photos=1');
    assert.equal(withPhotos.count('Фото недоступно'), 1, 'заглушка на месте потерянного фото');
    assert.equal(withPhotos.images.length - without.images.length, 2, 'встроены два оставшихся фото');
    assert.ok(warnings.some((w) => w.includes(row.file_name)), 'потерянный файл — в логе');
  });
});

describe('PDF: уравнение «Внесено − Потрачено = Остаток»', () => {
  it('«−» и «=» стоят посередине между суммами, а не вплотную к следующей (иначе «−1 045 000 ₸» читается как минус)', { skip: SKIP }, async () => {
    const { renderObjectReport } = await import('../server/pdf/report.js');
    const { PdfDocument } = await import('../server/pdf/layout.js');
    const { formatMoney } = await import('../server/i18n/index.js');
    const totals = { income: 2_500_000, expense: 1_045_000, balance: 1_455_000 };
    for (const lang of ['ru', 'kk']) {
      const buffer = renderObjectReport({ lang, object: { title: 'Highvill', totals }, entries: [], fonts: FONTS, logoPath: LOGO_PDF_PATH });
      const content = analyze(buffer).contents.map((o) => o.data.toString('latin1')).join('\n');
      // те же шрифты — те же номера глифов и ширины
      const probe = new PdfDocument({ fonts: FONTS });
      const run = (str, bold) => {
        const hex = probe.font(bold).font.encode(str);
        const m = new RegExp(`/F\\d+ ([\\d.]+) Tf 1 0 0 1 ([\\d.]+) ([\\d.]+) Tm ${hex} Tj`).exec(content);
        assert.ok(m, `${lang}: в PDF есть «${str}»`);
        return { size: Number(m[1]), x: Number(m[2]), w: probe.textWidth(str, Number(m[1]), bold) };
      };
      const income = run(formatMoney(totals.income), true);
      const expense = run(formatMoney(totals.expense), true);
      const balance = run(formatMoney(totals.balance), true);
      const minus = run('−', false);
      const equals = run('=', false);
      const center = (r) => r.x + r.w / 2;
      // зазор слева и справа от знака одинаковый (с точностью до 1 pt)
      const minusLeft = minus.x - (income.x + income.w);
      const minusRight = expense.x - (minus.x + minus.w);
      assert.ok(Math.abs(minusLeft - minusRight) < 1, `${lang}: «−» по центру: ${minusLeft.toFixed(1)} / ${minusRight.toFixed(1)}`);
      assert.ok(minusRight > 12, `${lang}: «−» не вплотную к сумме расходов (${minusRight.toFixed(1)} pt)`);
      assert.ok(center(equals) > expense.x + expense.w && center(equals) < balance.x, `${lang}: «=» между расходом и плашкой`);
      const equalsLeft = equals.x - (expense.x + expense.w);
      assert.ok(equalsLeft > 12, `${lang}: «=» не вплотную к сумме расходов (${equalsLeft.toFixed(1)} pt)`);
    }
  });
});
