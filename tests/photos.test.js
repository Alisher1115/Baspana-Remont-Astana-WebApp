// Фото чеков: загрузка, проверки, лимиты, выдача, права, удаление файлов.
// Контракт: docs/SPEC.md (v2) §4 (attachments), §5.4, §6 «Записи и фото», §7.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  start,
  seedUsers,
  createObject,
  addEntry,
  uploadPhoto,
  logoJpeg,
  jpegVariant,
  assertError,
  assertSecurityHeaders,
  isIso,
  eventually,
  PHOTO_MAX_BYTES,
} from './helpers.js';

const TODAY = '2026-12-18';
const FILE_NAME_RE = /^[0-9a-f]{32}\.jpg$/;

describe('фото чеков (§7)', () => {
  let ctx;
  let u;
  let obj;
  let foreignObj;

  before(async () => {
    ctx = await start({ devLogin: true });
    u = await seedUsers(ctx);
    obj = await createObject(ctx, u.adminCookie, { title: 'Квартира Айгерим', clientId: u.c1.id });
    foreignObj = await createObject(ctx, u.adminCookie, { title: 'Квартира Бекзата', clientId: u.c2.id });
  });
  after(async () => {
    await ctx.close();
  });

  const newExpense = async (objectId = obj.id, description = 'Сухие смеси') =>
    (await addEntry(ctx, u.adminCookie, objectId, { kind: 'expense', amount: 1_000_000, date: TODAY, description })).entry;
  const attachmentsCount = (entryId) => ctx.db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE entry_id = ?').get(entryId).n;
  const rowOf = (id) => ctx.db.prepare('SELECT * FROM attachments WHERE id = ?').get(id);
  const fileOf = (id) => path.join(ctx.uploadDir, rowOf(id).file_name);
  const getPhoto = (id, cookie) => fetch(`${ctx.base}/api/attachments/${id}`, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
  const upload = async (entryId, bytes) => {
    const r = await uploadPhoto(ctx, entryId, bytes, { cookie: u.adminCookie });
    assert.equal(r.status, 201, `загрузка фото: ${r.status} ${r.text}`);
    return r.body.attachment;
  };

  it('logo-pdf.jpg → 201 {attachment} 707×158; файл в uploadDir под случайным именем', async () => {
    const entry = await newExpense();
    const bytes = logoJpeg();
    const r = await uploadPhoto(ctx, entry.id, bytes, { cookie: u.adminCookie });
    assert.equal(r.status, 201, r.text);
    const a = r.body.attachment;
    for (const k of ['id', 'entryId', 'size', 'width', 'height', 'url', 'createdAt']) assert.ok(k in a, `Attachment.${k}`);
    assert.equal(typeof a.id, 'number');
    assert.equal(a.entryId, entry.id);
    assert.equal(a.width, 707);
    assert.equal(a.height, 158);
    assert.equal(a.size, bytes.length);
    assert.equal(a.url, `/api/attachments/${a.id}`);
    assert.ok(isIso(a.createdAt), `createdAt ISO: ${a.createdAt}`);

    const row = rowOf(a.id);
    assert.ok(row, 'строка в attachments');
    assert.equal(row.entry_id, entry.id);
    assert.match(row.file_name, FILE_NAME_RE, 'имя файла — 32 hex + .jpg');
    assert.deepEqual([row.size, row.width, row.height], [bytes.length, 707, 158]);
    const file = path.join(ctx.uploadDir, row.file_name);
    assert.ok(fs.existsSync(file), 'файл лежит в UPLOAD_DIR');
    assert.ok(fs.readFileSync(file).equals(bytes), 'байты файла совпадают с загруженными');
    for (const f of fs.readdirSync(ctx.uploadDir)) assert.match(f, FILE_NAME_RE, `в UPLOAD_DIR нет временных файлов: ${f}`);
  });

  it('Entry.attachments перечисляет фото с url (GET объекта и PATCH записи)', async () => {
    const entry = await newExpense();
    const a1 = await upload(entry.id, jpegVariant('list-1'));
    const a2 = await upload(entry.id, jpegVariant('list-2'));
    const g = await ctx.api('GET', `/api/objects/${obj.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(g.status, 200);
    const e = g.body.entries.find((x) => x.id === entry.id);
    assert.ok(Array.isArray(e.attachments));
    assert.deepEqual(
      e.attachments.map((x) => x.id).sort((a, b) => a - b),
      [a1.id, a2.id].sort((a, b) => a - b),
    );
    for (const x of e.attachments) {
      assert.equal(x.url, `/api/attachments/${x.id}`);
      assert.equal(x.entryId, entry.id);
      assert.equal(x.width, 707);
      assert.equal(x.height, 158);
    }
    const asClient = await ctx.api('GET', `/api/objects/${obj.id}`, undefined, { cookie: u.c1Cookie });
    assert.equal(asClient.body.entries.find((x) => x.id === entry.id).attachments.length, 2, 'клиент видит фото своего объекта');

    const p = await ctx.api('PATCH', `/api/entries/${entry.id}`, { description: 'Сухие смеси, 20 мешков' }, { cookie: u.adminCookie });
    assert.equal(p.status, 200);
    assert.equal(p.body.entry.attachments.length, 2);

    // перевод записи в доход фото не удаляет (§7)
    const k = await ctx.api('PATCH', `/api/entries/${entry.id}`, { kind: 'income' }, { cookie: u.adminCookie });
    assert.equal(k.status, 200);
    assert.equal(k.body.entry.attachments.length, 2);
  });

  it('не JPEG → 400 photo_invalid, ничего не сохраняется', async () => {
    const entry = await newExpense();
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
    const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1');
    for (const bytes of [png, gif, Buffer.from('просто текст, не картинка'), Buffer.from([0xff, 0xd8])]) {
      const r = await uploadPhoto(ctx, entry.id, bytes, { cookie: u.adminCookie });
      assertError(r, 400, 'photo_invalid');
    }
    assert.equal(attachmentsCount(entry.id), 0);
  });

  it('пустое тело → 400 photo_invalid', async () => {
    const entry = await newExpense();
    const r = await uploadPhoto(ctx, entry.id, Buffer.alloc(0), { cookie: u.adminCookie });
    assertError(r, 400, 'photo_invalid');
    assert.equal(attachmentsCount(entry.id), 0);
  });

  it('JPEG-заголовок без маркера SOF (размеры не читаются) → 400 photo_invalid', async () => {
    const entry = await newExpense();
    const logo = logoJpeg();
    // SOI + APP0 + таблицы квантования, затем сразу EOI — SOF0 отрезан
    const noSof = Buffer.concat([logo.subarray(0, 158), Buffer.from([0xff, 0xd9])]);
    const r = await uploadPhoto(ctx, entry.id, noSof, { cookie: u.adminCookie });
    assertError(r, 400, 'photo_invalid');
    assert.equal(attachmentsCount(entry.id), 0);
  });

  it('больше 8 МБ → 413 photo_too_large; файл не остаётся; сервер продолжает работать', async () => {
    const entry = await newExpense();
    const before = fs.readdirSync(ctx.uploadDir).length;
    const big = Buffer.alloc(PHOTO_MAX_BYTES + 1, 0x00);
    logoJpeg().copy(big, 0); // валидное начало JPEG (FF D8 FF … SOF0)
    const r = await uploadPhoto(ctx, entry.id, big, { cookie: u.adminCookie });
    assertError(r, 413, 'photo_too_large');
    assert.equal(attachmentsCount(entry.id), 0);
    await eventually(() => fs.readdirSync(ctx.uploadDir).length === before, 'в UPLOAD_DIR не осталось файлов от отклонённой загрузки');
    const ok = await ctx.api('GET', '/api/auth/me', undefined, { cookie: u.adminCookie });
    assert.equal(ok.status, 200);
  });

  it('11-е фото у записи → 400 photo_limit', async () => {
    const entry = await newExpense();
    for (let i = 1; i <= 10; i++) await upload(entry.id, jpegVariant(`limit-${i}`));
    assert.equal(attachmentsCount(entry.id), 10);
    const r = await uploadPhoto(ctx, entry.id, jpegVariant('limit-11'), { cookie: u.adminCookie });
    assertError(r, 400, 'photo_limit');
    assert.equal(attachmentsCount(entry.id), 10);
    const other = await newExpense();
    await upload(other.id, jpegVariant('limit-other')); // лимит — на запись, а не на объект
  });

  it('без X-Requested-With → 403 csrf; чужой Origin → 403 csrf; ничего не сохраняется', async () => {
    const entry = await newExpense();
    const noXrw = await uploadPhoto(ctx, entry.id, logoJpeg(), { cookie: u.adminCookie, headers: { 'X-Requested-With': null } });
    assertError(noXrw, 403, 'csrf');
    const evil = await uploadPhoto(ctx, entry.id, logoJpeg(), { cookie: u.adminCookie, headers: { Origin: 'https://evil.example' } });
    assertError(evil, 403, 'csrf');
    assert.equal(attachmentsCount(entry.id), 0);
  });

  it('без входа → 401; клиент загружает или удаляет фото → 403 forbidden', async () => {
    const entry = await newExpense();
    assertError(await uploadPhoto(ctx, entry.id, logoJpeg()), 401, 'unauthorized');
    assertError(await uploadPhoto(ctx, entry.id, logoJpeg(), { cookie: u.c1Cookie }), 403, 'forbidden');
    assert.equal(attachmentsCount(entry.id), 0);
    const a = await upload(entry.id, jpegVariant('client-delete'));
    assertError(await ctx.api('DELETE', `/api/attachments/${a.id}`, undefined, { cookie: u.c1Cookie }), 403, 'forbidden');
    assert.ok(rowOf(a.id), 'фото на месте');
  });

  it('несуществующая запись → 404 not_found', async () => {
    const r = await uploadPhoto(ctx, 999999, logoJpeg(), { cookie: u.adminCookie });
    assertError(r, 404, 'not_found');
  });

  it('выдача: admin и клиент объекта получают image/jpeg, inline, Cache-Control private', async () => {
    const entry = await newExpense();
    const bytes = jpegVariant('serve');
    const a = await upload(entry.id, bytes);
    for (const cookie of [u.adminCookie, u.c1Cookie]) {
      const res = await getPhoto(a.id, cookie);
      const body = Buffer.from(await res.arrayBuffer());
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/jpeg');
      assert.match(res.headers.get('content-disposition') || '', /^inline/);
      const cc = res.headers.get('cache-control') || '';
      assert.match(cc, /\bprivate\b/, `Cache-Control: ${cc}`);
      assert.match(cc, /max-age=86400/, `Cache-Control: ${cc}`);
      assert.doesNotMatch(cc, /no-store/);
      assertSecurityHeaders(res.headers, 'фото');
      assert.ok(body.equals(bytes), 'байты совпадают с загруженными');
    }
  });

  it('выдача: другой клиент → 404, без входа → 401, несуществующее → 404', async () => {
    const entry = await newExpense();
    const a = await upload(entry.id, jpegVariant('foreign'));
    const other = await getPhoto(a.id, u.c2Cookie);
    assert.equal(other.status, 404);
    assert.match(other.headers.get('content-type') || '', /^application\/json/);
    assert.equal((await other.json()).code, 'not_found');
    const anon = await getPhoto(a.id);
    assert.equal(anon.status, 401);
    assert.equal((await anon.json()).code, 'unauthorized');
    const missing = await getPhoto(999999, u.adminCookie);
    assert.equal(missing.status, 404);
    await missing.arrayBuffer();

    // фото чужого объекта для его клиента доступно, для нашего — нет
    const fe = await newExpense(foreignObj.id, 'Плитка');
    const fa = await upload(fe.id, jpegVariant('foreign-2'));
    assert.equal((await getPhoto(fa.id, u.c2Cookie)).status, 200);
    const res = await getPhoto(fa.id, u.c1Cookie);
    assert.equal(res.status, 404);
    await res.arrayBuffer();
  });

  it('DELETE фото (admin) → 204, файл удалён, выдача → 404, запись без фото; повторно → 404', async () => {
    const entry = await newExpense();
    const a = await upload(entry.id, jpegVariant('delete'));
    const keep = await upload(entry.id, jpegVariant('keep'));
    const file = fileOf(a.id);
    const keepFile = fileOf(keep.id);
    assert.ok(fs.existsSync(file));

    const d = await ctx.api('DELETE', `/api/attachments/${a.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(d.status, 204, d.text);
    assert.equal(rowOf(a.id), undefined, 'строка удалена');
    await eventually(() => !fs.existsSync(file), 'файл фото удалён с диска');
    assert.ok(fs.existsSync(keepFile), 'другое фото не тронуто');

    const g = await getPhoto(a.id, u.adminCookie);
    assert.equal(g.status, 404);
    await g.arrayBuffer();
    const o = await ctx.api('GET', `/api/objects/${obj.id}`, undefined, { cookie: u.adminCookie });
    assert.deepEqual(o.body.entries.find((x) => x.id === entry.id).attachments.map((x) => x.id), [keep.id]);
    assertError(await ctx.api('DELETE', `/api/attachments/${a.id}`, undefined, { cookie: u.adminCookie }), 404, 'not_found');
  });

  it('DELETE записи удаляет её фото и файлы', async () => {
    const entry = await newExpense();
    const a1 = await upload(entry.id, jpegVariant('entry-del-1'));
    const a2 = await upload(entry.id, jpegVariant('entry-del-2'));
    const files = [fileOf(a1.id), fileOf(a2.id)];
    const d = await ctx.api('DELETE', `/api/entries/${entry.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(d.status, 200, d.text);
    assert.ok(d.body.totals, '{totals}');
    assert.equal(attachmentsCount(entry.id), 0);
    await eventually(() => files.every((f) => !fs.existsSync(f)), 'файлы фото удалённой записи удалены с диска');
    const g = await getPhoto(a1.id, u.adminCookie);
    assert.equal(g.status, 404);
    await g.arrayBuffer();
  });

  it('DELETE объекта удаляет фото всех его записей и файлы', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Объект на удаление', clientId: u.c1.id });
    const e1 = await newExpense(o.id, 'Электрика');
    const e2 = await newExpense(o.id, 'Плитка');
    const a1 = await upload(e1.id, jpegVariant('obj-del-1'));
    const a2 = await upload(e2.id, jpegVariant('obj-del-2'));
    const files = [fileOf(a1.id), fileOf(a2.id)];
    const d = await ctx.api('DELETE', `/api/objects/${o.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(d.status, 204, d.text);
    assert.equal(rowOf(a1.id), undefined);
    assert.equal(rowOf(a2.id), undefined);
    await eventually(() => files.every((f) => !fs.existsSync(f)), 'файлы фото удалённого объекта удалены с диска');
  });

  it('id (и адрес) удалённого фото не достаётся новому: кэш браузера не покажет старый чек', async () => {
    const entry = await newExpense(obj.id, 'Ошибочный чек');
    const old = await upload(entry.id, jpegVariant('reuse-old'));
    assert.equal(ctx.db.prepare('SELECT MAX(id) AS m FROM attachments').get().m, old.id, 'фото — последнее в таблице');
    const d = await ctx.api('DELETE', `/api/attachments/${old.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(d.status, 204, d.text);
    const fresh = await upload(entry.id, jpegVariant('reuse-new'));
    assert.notEqual(fresh.id, old.id, 'новый id');
    assert.notEqual(fresh.url, old.url, 'новый адрес /api/attachments/<id>');
    const g = await getPhoto(old.id, u.adminCookie);
    assert.equal(g.status, 404, 'старый адрес больше ничего не отдаёт');
    await g.arrayBuffer();

    // То же после удаления записи целиком: новая запись и её фото получают новые id.
    const d2 = await ctx.api('DELETE', `/api/entries/${entry.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(d2.status, 200, d2.text);
    const again = await newExpense(obj.id, 'Правильный чек');
    assert.notEqual(again.id, entry.id, 'id удалённой записи не переиспользуется');
    const third = await upload(again.id, jpegVariant('reuse-third'));
    assert.ok(third.id > fresh.id, `id фото растут: ${fresh.id} → ${third.id}`);
  });
});
