// Объекты, записи, клиенты, приглашения, изоляция клиентов, 404.
// Контракт: docs/SPEC.md (v2) §3, §4, §5.3, §5.4 «Права», §6.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  start,
  seedUsers,
  devLogin,
  isIso,
  sha256hex,
  assertError,
  assertValidation,
  createObject,
  addEntry,
  eventually,
} from './helpers.js';

const TODAY = '2026-12-18';

const OBJECT_KEYS = [
  'id',
  'title',
  'address',
  'status',
  'client',
  'totals',
  'entriesCount',
  'lastEntryDate',
  'unseenCount',
  'createdAt',
  'updatedAt',
];
const ENTRY_KEYS = ['id', 'objectId', 'kind', 'amount', 'date', 'description', 'attachments', 'createdAt', 'updatedAt'];
const CLIENT_KEYS = [
  'id',
  'name',
  'email',
  'phone',
  'lang',
  'notify',
  'notifyEmail',
  'objectsCount',
  'identities',
  'invite',
  'lastLogin',
  'activeSessions',
  'createdAt',
];

// ---------------------------------------------------------------------------
describe('объекты (admin)', () => {
  let ctx;
  let u;
  before(async () => {
    ctx = await start({ devLogin: true });
    u = await seedUsers(ctx);
  });
  after(async () => {
    await ctx.close();
  });

  it('POST создаёт объект: 201 и полный ObjectSummary', async () => {
    const r = await ctx.api(
      'POST',
      '/api/objects',
      { title: '  Квартира на Есиле  ', address: 'ЖК Highvill, кв. 12', clientId: u.c1.id },
      { cookie: u.adminCookie },
    );
    assert.equal(r.status, 201, r.text);
    const o = r.body.object;
    for (const k of OBJECT_KEYS) assert.ok(k in o, `ObjectSummary.${k}`);
    assert.equal(typeof o.id, 'number');
    assert.equal(o.title, 'Квартира на Есиле', 'название хранится после trim');
    assert.equal(o.address, 'ЖК Highvill, кв. 12');
    assert.equal(o.status, 'active');
    assert.deepEqual(o.client, { id: u.c1.id, name: 'Айгерим' });
    assert.deepEqual(o.totals, { income: 0, expense: 0, balance: 0 });
    assert.equal(o.entriesCount, 0);
    assert.equal(o.lastEntryDate, null);
    assert.equal(o.unseenCount, 0, 'у admin unseenCount всегда 0');
    assert.ok(isIso(o.createdAt), `createdAt ISO: ${o.createdAt}`);
    assert.ok(isIso(o.updatedAt), `updatedAt ISO: ${o.updatedAt}`);

    const g = await ctx.api('GET', `/api/objects/${o.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(g.status, 200);
    assert.equal(g.body.object.id, o.id);
    assert.equal(g.body.object.title, 'Квартира на Есиле');
    assert.deepEqual(g.body.entries, []);
    assert.ok('seenAt' in g.body, 'GET /api/objects/:id возвращает seenAt');
  });

  it('POST без клиента и адреса: client=null, address="", статус можно задать', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Дом в Сарыарке', status: 'done' });
    assert.equal(o.client, null);
    assert.equal(o.address, '');
    assert.equal(o.status, 'done');
    const o2 = await createObject(ctx, u.adminCookie, { title: 'Офис', clientId: null });
    assert.equal(o2.client, null);
  });

  it('валидация title: пусто, пробелы, нет поля, 121 символ → 400 title_invalid; 120 — можно', async () => {
    for (const title of ['', '   ', undefined, 'а'.repeat(121), 42]) {
      const r = await ctx.api('POST', '/api/objects', { title }, { cookie: u.adminCookie });
      assertValidation(r, 'title');
    }
    const ok = await createObject(ctx, u.adminCookie, { title: 'а'.repeat(120) });
    assert.equal(ok.title.length, 120);
  });

  it('валидация address: 201 символ → 400 address_invalid; 200 — можно', async () => {
    const r = await ctx.api('POST', '/api/objects', { title: 'Квартира', address: 'а'.repeat(201) }, { cookie: u.adminCookie });
    assertValidation(r, 'address');
    const ok = await createObject(ctx, u.adminCookie, { title: 'Квартира', address: 'а'.repeat(200) });
    assert.equal(ok.address.length, 200);
  });

  it('валидация clientId: admin, несуществующий, строка → 400 client_invalid, field clientId', async () => {
    for (const clientId of [u.admin.id, 999999, 'abc', -1, 1.5]) {
      const r = await ctx.api('POST', '/api/objects', { title: 'Квартира', clientId }, { cookie: u.adminCookie });
      assertValidation(r, 'clientId', 'client_invalid');
    }
  });

  it('валидация status → 400 status_invalid', async () => {
    for (const status of ['archived', '', 'ACTIVE', 1]) {
      const r = await ctx.api('POST', '/api/objects', { title: 'Квартира', status }, { cookie: u.adminCookie });
      assertValidation(r, 'status');
    }
  });

  it('PATCH частичный: меняется только переданное поле', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Квартира', address: 'Есиль', clientId: u.c1.id });

    let r = await ctx.api('PATCH', `/api/objects/${o.id}`, { status: 'done' }, { cookie: u.adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.body.object.status, 'done');
    assert.equal(r.body.object.title, 'Квартира');
    assert.equal(r.body.object.address, 'Есиль');
    assert.deepEqual(r.body.object.client, { id: u.c1.id, name: 'Айгерим' });

    r = await ctx.api('PATCH', `/api/objects/${o.id}`, { title: 'Квартира 2' }, { cookie: u.adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.body.object.title, 'Квартира 2');
    assert.equal(r.body.object.status, 'done');
    assert.equal(r.body.object.address, 'Есиль');
    assert.deepEqual(r.body.object.client, { id: u.c1.id, name: 'Айгерим' });

    r = await ctx.api('PATCH', `/api/objects/${o.id}`, { clientId: u.c2.id }, { cookie: u.adminCookie });
    assert.deepEqual(r.body.object.client, { id: u.c2.id, name: 'Бекзат' });

    r = await ctx.api('PATCH', `/api/objects/${o.id}`, { clientId: null }, { cookie: u.adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.body.object.client, null);
    assert.equal(r.body.object.title, 'Квартира 2');

    const g = await ctx.api('GET', `/api/objects/${o.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(g.body.object.title, 'Квартира 2');
    assert.equal(g.body.object.status, 'done');
    assert.equal(g.body.object.client, null);
  });

  it('PATCH валидирует поля так же, как POST', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Квартира' });
    const c = { cookie: u.adminCookie };
    assertValidation(await ctx.api('PATCH', `/api/objects/${o.id}`, { title: '  ' }, c), 'title');
    assertValidation(await ctx.api('PATCH', `/api/objects/${o.id}`, { title: 'а'.repeat(121) }, c), 'title');
    assertValidation(await ctx.api('PATCH', `/api/objects/${o.id}`, { address: 'а'.repeat(201) }, c), 'address');
    assertValidation(await ctx.api('PATCH', `/api/objects/${o.id}`, { clientId: u.admin.id }, c), 'clientId', 'client_invalid');
    assertValidation(await ctx.api('PATCH', `/api/objects/${o.id}`, { status: 'closed' }, c), 'status');
    const g = await ctx.api('GET', `/api/objects/${o.id}`, undefined, c);
    assert.equal(g.body.object.title, 'Квартира');
  });

  it('несуществующий объект: GET/PATCH/DELETE/POST entries/report.pdf → 404 not_found', async () => {
    const c = { cookie: u.adminCookie };
    assertError(await ctx.api('GET', '/api/objects/999999', undefined, c), 404, 'not_found');
    assertError(await ctx.api('PATCH', '/api/objects/999999', { title: 'x' }, c), 404, 'not_found');
    assertError(await ctx.api('DELETE', '/api/objects/999999', undefined, c), 404, 'not_found');
    const e = await ctx.api(
      'POST',
      '/api/objects/999999/entries',
      { kind: 'income', amount: 100, date: TODAY, description: 'Предоплата' },
      c,
    );
    assertError(e, 404, 'not_found');
    assertError(await ctx.api('GET', '/api/objects/999999/report.pdf', undefined, c), 404, 'not_found');
  });

  it('DELETE: 204, объект исчезает, записи удаляются каскадом', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'На снос', clientId: u.c1.id });
    const { entry } = await addEntry(ctx, u.adminCookie, o.id, {
      kind: 'expense',
      amount: 5000,
      date: TODAY,
      description: 'Доставка',
    });
    const d = await ctx.api('DELETE', `/api/objects/${o.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(d.status, 204);
    assert.equal(d.text, '');
    assert.equal((await ctx.api('GET', `/api/objects/${o.id}`, undefined, { cookie: u.adminCookie })).status, 404);
    const p = await ctx.api('PATCH', `/api/entries/${entry.id}`, { amount: 1 }, { cookie: u.adminCookie });
    assertError(p, 404, 'not_found');
    const del = await ctx.api('DELETE', `/api/entries/${entry.id}`, undefined, { cookie: u.adminCookie });
    assertError(del, 404, 'not_found');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM entries WHERE object_id = ?').get(o.id).n, 0);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM notification_events WHERE object_id = ?').get(o.id).n, 0, 'события удалены');
    const list = await ctx.api('GET', '/api/objects', undefined, { cookie: u.adminCookie });
    assert.ok(!list.body.objects.some((x) => x.id === o.id));
  });
});

// ---------------------------------------------------------------------------
describe('записи и итоги', () => {
  let ctx;
  let u;
  let obj;
  before(async () => {
    ctx = await start({ devLogin: true });
    u = await seedUsers(ctx);
    obj = await createObject(ctx, u.adminCookie, { title: 'Квартира', clientId: u.c1.id });
  });
  after(async () => {
    await ctx.close();
  });

  it('пример из ТЗ: внесено 2 500 000, расход 1 000 000 → остаток 1 500 000', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Пример из ТЗ', clientId: u.c1.id });
    const a = await addEntry(ctx, u.adminCookie, o.id, {
      kind: 'income',
      amount: 2_500_000,
      date: '2026-12-01',
      description: 'Предоплата',
    });
    for (const k of ENTRY_KEYS) assert.ok(k in a.entry, `Entry.${k}`);
    assert.equal(typeof a.entry.id, 'number');
    assert.equal(a.entry.objectId, o.id);
    assert.equal(a.entry.kind, 'income');
    assert.equal(a.entry.amount, 2_500_000);
    assert.equal(a.entry.date, '2026-12-01');
    assert.equal(a.entry.description, 'Предоплата');
    assert.deepEqual(a.entry.attachments, []);
    assert.ok(isIso(a.entry.createdAt));
    assert.ok(isIso(a.entry.updatedAt));
    assert.deepEqual(a.totals, { income: 2_500_000, expense: 0, balance: 2_500_000 });

    const b = await addEntry(ctx, u.adminCookie, o.id, {
      kind: 'expense',
      amount: 1_000_000,
      date: '2026-12-05',
      description: '  Сухие смеси  ',
    });
    assert.equal(b.entry.description, 'Сухие смеси', 'описание хранится после trim');
    const row = ctx.db.prepare('SELECT amount, entry_date, created_by FROM entries WHERE id = ?').get(b.entry.id);
    assert.deepEqual({ ...row }, { amount: 1_000_000, entry_date: '2026-12-05', created_by: u.admin.id }, 'строка entries: целые тенге, дата, автор');
    assert.deepEqual(b.totals, { income: 2_500_000, expense: 1_000_000, balance: 1_500_000 });

    const g = await ctx.api('GET', `/api/objects/${o.id}`, undefined, { cookie: u.c1Cookie });
    assert.equal(g.status, 200);
    assert.deepEqual(g.body.object.totals, { income: 2_500_000, expense: 1_000_000, balance: 1_500_000 });
    assert.equal(g.body.object.entriesCount, 2);
    assert.equal(g.body.object.lastEntryDate, '2026-12-05');
    assert.equal(g.body.entries.length, 2);
    for (const e of g.body.entries) assert.deepEqual(e.attachments, []);

    const list = await ctx.api('GET', '/api/objects', undefined, { cookie: u.adminCookie });
    const s = list.body.objects.find((x) => x.id === o.id);
    assert.deepEqual(s.totals, { income: 2_500_000, expense: 1_000_000, balance: 1_500_000 });
  });

  it('перерасход: остаток отрицательный', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Перерасход' });
    await addEntry(ctx, u.adminCookie, o.id, { kind: 'income', amount: 100_000, date: TODAY, description: 'Аванс' });
    const r = await addEntry(ctx, u.adminCookie, o.id, {
      kind: 'expense',
      amount: 400_000,
      date: TODAY,
      description: 'Плитка',
    });
    assert.deepEqual(r.totals, { income: 100_000, expense: 400_000, balance: -300_000 });
  });

  it('PATCH записи: частично, итоги пересчитываются, смена kind переносит сумму', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Правка записей' });
    await addEntry(ctx, u.adminCookie, o.id, { kind: 'income', amount: 1_000_000, date: '2026-11-01', description: 'Предоплата' });
    const { entry } = await addEntry(ctx, u.adminCookie, o.id, {
      kind: 'expense',
      amount: 300_000,
      date: '2026-11-02',
      description: 'Электрика',
    });

    let r = await ctx.api('PATCH', `/api/entries/${entry.id}`, { amount: 350_000 }, { cookie: u.adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.body.entry.amount, 350_000);
    assert.equal(r.body.entry.kind, 'expense');
    assert.equal(r.body.entry.date, '2026-11-02');
    assert.equal(r.body.entry.description, 'Электрика');
    assert.deepEqual(r.body.entry.attachments, []);
    assert.deepEqual(r.body.totals, { income: 1_000_000, expense: 350_000, balance: 650_000 });

    r = await ctx.api('PATCH', `/api/entries/${entry.id}`, { description: 'Электрика, кабель' }, { cookie: u.adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.body.entry.description, 'Электрика, кабель');
    assert.equal(r.body.entry.amount, 350_000);

    r = await ctx.api('PATCH', `/api/entries/${entry.id}`, { date: '2026-11-20' }, { cookie: u.adminCookie });
    assert.equal(r.body.entry.date, '2026-11-20');

    r = await ctx.api('PATCH', `/api/entries/${entry.id}`, { kind: 'income' }, { cookie: u.adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.body.entry.kind, 'income');
    assert.deepEqual(r.body.totals, { income: 1_350_000, expense: 0, balance: 1_350_000 });

    const g = await ctx.api('GET', `/api/objects/${o.id}`, undefined, { cookie: u.adminCookie });
    assert.deepEqual(g.body.object.totals, { income: 1_350_000, expense: 0, balance: 1_350_000 });
    assert.equal(g.body.object.lastEntryDate, '2026-11-20');
  });

  it('DELETE записи → 200 {totals}', async () => {
    const o = await createObject(ctx, u.adminCookie, { title: 'Удаление записей' });
    await addEntry(ctx, u.adminCookie, o.id, { kind: 'income', amount: 2_500_000, date: TODAY, description: 'Предоплата' });
    const { entry } = await addEntry(ctx, u.adminCookie, o.id, {
      kind: 'expense',
      amount: 1_000_000,
      date: TODAY,
      description: 'Сухие смеси',
    });
    const r = await ctx.api('DELETE', `/api/entries/${entry.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.totals, { income: 2_500_000, expense: 0, balance: 2_500_000 });
    const again = await ctx.api('DELETE', `/api/entries/${entry.id}`, undefined, { cookie: u.adminCookie });
    assertError(again, 404, 'not_found');
    const g = await ctx.api('GET', `/api/objects/${o.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(g.body.object.entriesCount, 1);
  });

  it('amount: 0, -5, 1.5, "100", 100000000001, null, нет поля → 400 amount_invalid', async () => {
    const bad = [0, -5, 1.5, '100', 100_000_000_001, null, undefined, true, 1e21, '2 500 000'];
    for (const amount of bad) {
      const r = await ctx.api(
        'POST',
        `/api/objects/${obj.id}/entries`,
        { kind: 'expense', amount, date: TODAY, description: 'Плитка' },
        { cookie: u.adminCookie },
      );
      assertValidation(r, 'amount');
    }
  });

  it('amount: 1 и 100 000 000 000 — допустимы', async () => {
    for (const amount of [1, 100_000_000_000]) {
      const r = await addEntry(ctx, u.adminCookie, obj.id, {
        kind: 'income',
        amount,
        date: TODAY,
        description: 'Граница суммы',
      });
      assert.equal(r.entry.amount, amount);
    }
  });

  it('date: несуществующие даты, год вне 2000–2100, другой формат → 400 date_invalid', async () => {
    const bad = ['2026-02-30', '2026-13-01', '1999-12-31', '18.12.2026', '2101-01-01', '2026-1-5', '2027-02-29', '', null, undefined, 20261218, '2026-12-18T10:00:00Z'];
    for (const date of bad) {
      const r = await ctx.api(
        'POST',
        `/api/objects/${obj.id}/entries`,
        { kind: 'expense', amount: 1000, date, description: 'Плитка' },
        { cookie: u.adminCookie },
      );
      assertValidation(r, 'date');
    }
  });

  it('date: 2028-02-29, 2000-01-01, 2100-12-31 — допустимы', async () => {
    for (const date of ['2028-02-29', '2000-01-01', '2100-12-31']) {
      const r = await addEntry(ctx, u.adminCookie, obj.id, { kind: 'expense', amount: 1000, date, description: 'Дата' });
      assert.equal(r.entry.date, date);
    }
  });

  it('description: обязательно, 1–300 символов после trim → иначе description_invalid', async () => {
    for (const description of ['', '   ', '\n\t ', undefined, null, 'а'.repeat(301)]) {
      const r = await ctx.api(
        'POST',
        `/api/objects/${obj.id}/entries`,
        { kind: 'expense', amount: 1000, date: TODAY, description },
        { cookie: u.adminCookie },
      );
      assertValidation(r, 'description');
    }
    const ok = await addEntry(ctx, u.adminCookie, obj.id, {
      kind: 'expense',
      amount: 1000,
      date: TODAY,
      description: 'а'.repeat(300),
    });
    assert.equal(ok.entry.description.length, 300);
  });

  it('kind: только income|expense → иначе kind_invalid', async () => {
    for (const kind of ['refund', '', 'INCOME', undefined, null]) {
      const r = await ctx.api(
        'POST',
        `/api/objects/${obj.id}/entries`,
        { kind, amount: 1000, date: TODAY, description: 'Плитка' },
        { cookie: u.adminCookie },
      );
      assertValidation(r, 'kind');
    }
  });

  it('PATCH записи валидирует поля; запись не меняется', async () => {
    const { entry } = await addEntry(ctx, u.adminCookie, obj.id, {
      kind: 'expense',
      amount: 7000,
      date: '2026-10-10',
      description: 'Доставка',
    });
    const c = { cookie: u.adminCookie };
    assertValidation(await ctx.api('PATCH', `/api/entries/${entry.id}`, { amount: 0 }, c), 'amount');
    assertValidation(await ctx.api('PATCH', `/api/entries/${entry.id}`, { amount: 10.5 }, c), 'amount');
    assertValidation(await ctx.api('PATCH', `/api/entries/${entry.id}`, { date: '2026-02-30' }, c), 'date');
    assertValidation(await ctx.api('PATCH', `/api/entries/${entry.id}`, { description: ' ' }, c), 'description');
    assertValidation(await ctx.api('PATCH', `/api/entries/${entry.id}`, { kind: 'other' }, c), 'kind');
    const g = await ctx.api('GET', `/api/objects/${obj.id}`, undefined, c);
    const e = g.body.entries.find((x) => x.id === entry.id);
    assert.deepEqual(
      { kind: e.kind, amount: e.amount, date: e.date, description: e.description },
      { kind: 'expense', amount: 7000, date: '2026-10-10', description: 'Доставка' },
    );
  });

  it('PATCH/DELETE несуществующей записи → 404', async () => {
    assertError(await ctx.api('PATCH', '/api/entries/999999', { amount: 5 }, { cookie: u.adminCookie }), 404, 'not_found');
    assertError(await ctx.api('DELETE', '/api/entries/999999', undefined, { cookie: u.adminCookie }), 404, 'not_found');
  });
});

// ---------------------------------------------------------------------------
describe('сортировка', () => {
  let ctx;
  let u;
  before(async () => {
    ctx = await start({ devLogin: true });
    u = await seedUsers(ctx);
  });
  after(async () => {
    await ctx.close();
  });

  it('объекты: сначала active, затем done; внутри по COALESCE(lastEntryDate, date(createdAt)) убыв., затем id убыв.', async () => {
    const c = u.adminCookie;
    const o1 = await createObject(ctx, c, { title: 'o1' });
    await addEntry(ctx, c, o1.id, { kind: 'income', amount: 1, date: '2001-05-05', description: 'a' });
    await addEntry(ctx, c, o1.id, { kind: 'income', amount: 1, date: '2000-01-01', description: 'b (создана позже, дата раньше)' });
    const o2 = await createObject(ctx, c, { title: 'o2' });
    await addEntry(ctx, c, o2.id, { kind: 'income', amount: 1, date: '2099-01-01', description: 'a' });
    const o3 = await createObject(ctx, c, { title: 'o3 без записей' }); // дата = date(createdAt), т. е. сегодня
    const o4 = await createObject(ctx, c, { title: 'o4 done' });
    await addEntry(ctx, c, o4.id, { kind: 'income', amount: 1, date: '2099-12-31', description: 'a' });
    await ctx.api('PATCH', `/api/objects/${o4.id}`, { status: 'done' }, { cookie: c });
    const o5 = await createObject(ctx, c, { title: 'o5 ничья с o2' });
    await addEntry(ctx, c, o5.id, { kind: 'expense', amount: 1, date: '2099-01-01', description: 'a' });
    const o6 = await createObject(ctx, c, { title: 'o6 done без записей', status: 'done' });

    const r = await ctx.api('GET', '/api/objects', undefined, { cookie: c });
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.body.objects.map((o) => o.title),
      [o5, o2, o3, o1, o4, o6].map((o) => o.title),
    );
    const byId = new Map(r.body.objects.map((o) => [o.id, o]));
    assert.equal(byId.get(o1.id).lastEntryDate, '2001-05-05', 'lastEntryDate — самая поздняя дата записи');
    assert.equal(byId.get(o1.id).entriesCount, 2);
    assert.equal(byId.get(o3.id).lastEntryDate, null);
    for (const o of r.body.objects) assert.equal(o.unseenCount, 0, 'у admin unseenCount всегда 0');
  });

  it('записи: по date убыв., затем id убыв.', async () => {
    const c = u.adminCookie;
    const o = await createObject(ctx, c, { title: 'Порядок записей' });
    const e1 = (await addEntry(ctx, c, o.id, { kind: 'income', amount: 1, date: '2026-01-01', description: 'e1' })).entry;
    const e2 = (await addEntry(ctx, c, o.id, { kind: 'expense', amount: 1, date: '2026-03-01', description: 'e2' })).entry;
    const e3 = (await addEntry(ctx, c, o.id, { kind: 'expense', amount: 1, date: '2026-01-01', description: 'e3' })).entry;
    const e4 = (await addEntry(ctx, c, o.id, { kind: 'income', amount: 1, date: '2026-02-15', description: 'e4' })).entry;
    const r = await ctx.api('GET', `/api/objects/${o.id}`, undefined, { cookie: c });
    assert.deepEqual(
      r.body.entries.map((e) => e.id),
      [e2.id, e4.id, e3.id, e1.id],
    );
    for (const k of ENTRY_KEYS) assert.ok(k in r.body.entries[0], `Entry.${k}`);
  });
});

// ---------------------------------------------------------------------------
describe('изоляция клиентов', () => {
  let ctx;
  let u;
  let own1;
  let own2;
  let foreign;
  let foreignEntry;
  let ownEntry;
  before(async () => {
    ctx = await start({ devLogin: true });
    u = await seedUsers(ctx);
    own1 = await createObject(ctx, u.adminCookie, { title: 'Свой 1', clientId: u.c1.id });
    own2 = await createObject(ctx, u.adminCookie, { title: 'Свой 2', clientId: u.c1.id });
    foreign = await createObject(ctx, u.adminCookie, { title: 'Чужой', clientId: u.c2.id });
    await createObject(ctx, u.adminCookie, { title: 'Без клиента' });
    ownEntry = (await addEntry(ctx, u.adminCookie, own1.id, { kind: 'income', amount: 2_500_000, date: TODAY, description: 'Предоплата' })).entry;
    foreignEntry = (await addEntry(ctx, u.adminCookie, foreign.id, { kind: 'income', amount: 10, date: TODAY, description: 'Чужие деньги' })).entry;
  });
  after(async () => {
    await ctx.close();
  });

  it('admin видит все объекты', async () => {
    const r = await ctx.api('GET', '/api/objects', undefined, { cookie: u.adminCookie });
    assert.equal(r.body.objects.length, 4);
  });

  it('клиент видит в списке только свои объекты', async () => {
    const r = await ctx.api('GET', '/api/objects', undefined, { cookie: u.c1Cookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.objects.map((o) => o.id).sort((a, b) => a - b), [own1.id, own2.id].sort((a, b) => a - b));
    for (const o of r.body.objects) for (const k of OBJECT_KEYS) assert.ok(k in o, `ObjectSummary.${k}`);
    const r2 = await ctx.api('GET', '/api/objects', undefined, { cookie: u.c2Cookie });
    assert.deepEqual(r2.body.objects.map((o) => o.id), [foreign.id]);
  });

  it('клиент без объектов — пустой список', async () => {
    const c3 = ctx.app.createUser({ role: 'client', name: 'Виктор', email: 'viktor@example.com' });
    const cookie = await devLogin(ctx, c3.id);
    const r = await ctx.api('GET', '/api/objects', undefined, { cookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.objects, []);
  });

  it('клиент открывает свой объект: записи и итоги', async () => {
    const r = await ctx.api('GET', `/api/objects/${own1.id}`, undefined, { cookie: u.c1Cookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.object.totals, { income: 2_500_000, expense: 0, balance: 2_500_000 });
    assert.deepEqual(r.body.entries.map((e) => e.id), [ownEntry.id]);
  });

  it('чужой объект и его PDF → 404, без утечки данных', async () => {
    const r = await ctx.api('GET', `/api/objects/${foreign.id}`, undefined, { cookie: u.c1Cookie });
    assertError(r, 404, 'not_found');
    assert.ok(!r.text.includes('Чужие деньги'));
    assert.ok(!r.text.includes('Чужой'));
    const pdf = await ctx.api('GET', `/api/objects/${foreign.id}/report.pdf`, undefined, { cookie: u.c1Cookie });
    assertError(pdf, 404, 'not_found');
  });

  it('любая запись клиентом → 403 forbidden, данные не меняются', async () => {
    const c = { cookie: u.c1Cookie };
    const attempts = [
      ['POST', '/api/objects', { title: 'Мой новый' }],
      ['PATCH', `/api/objects/${own1.id}`, { title: 'Взлом' }],
      ['PATCH', `/api/objects/${foreign.id}`, { title: 'Взлом' }],
      ['DELETE', `/api/objects/${own1.id}`],
      ['DELETE', `/api/objects/${foreign.id}`],
      ['POST', `/api/objects/${own1.id}/entries`, { kind: 'income', amount: 1, date: TODAY, description: 'x' }],
      ['POST', `/api/objects/${foreign.id}/entries`, { kind: 'income', amount: 1, date: TODAY, description: 'x' }],
      ['PATCH', `/api/entries/${ownEntry.id}`, { amount: 1 }],
      ['PATCH', `/api/entries/${foreignEntry.id}`, { amount: 1 }],
      ['DELETE', `/api/entries/${ownEntry.id}`],
      ['DELETE', `/api/entries/${foreignEntry.id}`],
      ['GET', '/api/clients'],
      ['POST', '/api/clients', { name: 'Новый' }],
      ['PATCH', `/api/clients/${u.c1.id}`, { name: 'Сам себе' }],
      ['PATCH', `/api/clients/${u.c2.id}`, { name: 'Чужой' }],
      ['DELETE', `/api/clients/${u.c2.id}`],
      ['POST', `/api/clients/${u.c1.id}/invite`],
      ['DELETE', `/api/clients/${u.c1.id}/identities/1`],
    ];
    for (const [method, p, body] of attempts) {
      const r = await ctx.api(method, p, body, c);
      assertError(r, 403, 'forbidden');
    }
    const g = await ctx.api('GET', `/api/objects/${own1.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(g.body.object.title, 'Свой 1');
    assert.deepEqual(g.body.object.totals, { income: 2_500_000, expense: 0, balance: 2_500_000 });
    const me = await ctx.api('GET', '/api/auth/me', undefined, c);
    assert.equal(me.body.user.name, 'Айгерим');
  });

  it('/api/auth/me клиента — User с ролью client, lang, notify, notifyEmail и hasGoogle', async () => {
    const r = await ctx.api('GET', '/api/auth/me', undefined, { cookie: u.c1Cookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.user, {
      id: u.c1.id,
      name: 'Айгерим',
      email: 'aigerim@example.com',
      role: 'client',
      lang: 'ru',
      notify: true,
      notifyEmail: 'aigerim@example.com', // куда реально уходят письма (как Client.notifyEmail)
      hasGoogle: false, // Google не привязан — выход с подтверждением (§13)
    });
  });
});

// ---------------------------------------------------------------------------
describe('клиенты (admin)', () => {
  const PUBLIC_URL = 'https://cabinet.example.kz';
  let ctx;
  let admin;
  let cookie;
  before(async () => {
    ctx = await start({ devLogin: true, publicUrl: PUBLIC_URL });
    admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    cookie = await devLogin(ctx, admin.id);
  });
  after(async () => {
    await ctx.close();
  });

  const tokenOf = (url) => url.slice(`${PUBLIC_URL}/invite/`.length);
  const insertIdentity = (userId, provider, subject, email, lastLoginAt) =>
    ctx.db
      .prepare('INSERT INTO identities (user_id, provider, subject, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, provider, subject, email, new Date().toISOString(), lastLoginAt);

  it('POST: 201 {client, invite}; почта в нижнем регистре; lang и notify сохраняются', async () => {
    const t0 = Date.now();
    const r = await ctx.api(
      'POST',
      '/api/clients',
      { name: 'Айгерим', email: 'Aigerim.N@Gmail.com', phone: '+7 701 123 45 67', lang: 'kk', notify: false },
      { cookie },
    );
    assert.equal(r.status, 201, r.text);
    const { client, invite } = r.body;
    for (const k of CLIENT_KEYS) assert.ok(k in client, `Client.${k}`);
    assert.ok(!('instagram' in client), 'поля instagram больше нет');
    assert.equal(typeof client.id, 'number');
    assert.equal(client.name, 'Айгерим');
    assert.equal(client.email, 'aigerim.n@gmail.com');
    assert.equal(client.phone, '+7 701 123 45 67');
    assert.equal(client.lang, 'kk');
    assert.equal(client.notify, false);
    assert.equal(client.notifyEmail, 'aigerim.n@gmail.com', 'notifyEmail — куда уйдут письма');
    assert.equal(client.objectsCount, 0);
    assert.deepEqual(client.identities, []);
    assert.ok(client.invite && isIso(client.invite.expiresAt), 'активное приглашение в Client.invite');
    assert.ok(isIso(client.createdAt));

    assert.ok(invite.url.startsWith(`${PUBLIC_URL}/invite/`), invite.url);
    assert.match(tokenOf(invite.url), /^[A-Za-z0-9_-]{43}$/, 'токен — 32 байта base64url');
    const exp = Date.parse(invite.expiresAt);
    const days7 = 7 * 24 * 3600 * 1000;
    assert.ok(exp >= t0 + days7 - 60_000 && exp <= Date.now() + days7 + 60_000, `срок 7 дней: ${invite.expiresAt}`);

    // в БД только sha256 токена
    const row = ctx.db.prepare('SELECT user_id FROM invites WHERE token_hash = ?').get(sha256hex(tokenOf(invite.url)));
    assert.equal(row?.user_id, client.id);
    const u = ctx.db.prepare('SELECT lang, notify, role FROM users WHERE id = ?').get(client.id);
    assert.deepEqual({ ...u }, { lang: 'kk', notify: 0, role: 'client' });

    const check = await ctx.api('GET', `/api/invites/${tokenOf(invite.url)}`);
    assert.equal(check.status, 200);
    assert.deepEqual(check.body, { valid: true, name: 'Айгерим', linkLogin: true });
  });

  it('минимальный клиент: только имя → email null, phone "", lang ru, notify true, notifyEmail null', async () => {
    const r = await ctx.api('POST', '/api/clients', { name: 'Минимум' }, { cookie });
    assert.equal(r.status, 201, r.text);
    const c = r.body.client;
    assert.equal(c.email, null);
    assert.equal(c.phone, '');
    assert.equal(c.lang, 'ru');
    assert.equal(c.notify, true);
    assert.equal(c.notifyEmail, null);
    for (const email of ['', null]) {
      const r2 = await ctx.api('POST', '/api/clients', { name: 'Минимум 2', email }, { cookie });
      assert.equal(r2.status, 201, r2.text);
      assert.equal(r2.body.client.email, null);
    }
  });

  it('email уникален (без учёта регистра, в т. ч. почта владельца) → 409 email_taken', async () => {
    const a = await ctx.api('POST', '/api/clients', { name: 'Почта A', email: 'same@example.com' }, { cookie });
    assert.equal(a.status, 201);
    for (const email of ['same@example.com', 'SAME@Example.com', 'owner@example.com', 'Owner@Example.com']) {
      const r = await ctx.api('POST', '/api/clients', { name: 'Почта B', email }, { cookie });
      assertError(r, 409, 'email_taken', 'email');
    }
  });

  it('валидация: name, email, phone, lang, notify → 400 с code и field', async () => {
    const cases = [
      [{ name: '' }, 'name'],
      [{ name: '   ' }, 'name'],
      [{}, 'name'],
      [{ name: 'а'.repeat(101) }, 'name'],
      [{ name: 'Клиент', email: 'not-an-email' }, 'email'],
      [{ name: 'Клиент', email: 'a b@example.com' }, 'email'],
      [{ name: 'Клиент', email: 'user@localhost' }, 'email'],
      [{ name: 'Клиент', email: `${'a'.repeat(250)}@x.kz` }, 'email'],
      [{ name: 'Клиент', phone: '1'.repeat(31) }, 'phone'],
      [{ name: 'Клиент', lang: 'en' }, 'lang'],
      [{ name: 'Клиент', lang: '' }, 'lang'],
      [{ name: 'Клиент', lang: 5 }, 'lang'],
      [{ name: 'Клиент', notify: 'yes' }, 'notify'],
      [{ name: 'Клиент', notify: 1 }, 'notify'],
    ];
    for (const [body, field] of cases) {
      const r = await ctx.api('POST', '/api/clients', body, { cookie });
      assertValidation(r, field);
    }
    const ok = await ctx.api('POST', '/api/clients', { name: 'а'.repeat(100), phone: '1'.repeat(30), lang: 'ru', notify: true }, { cookie });
    assert.equal(ok.status, 201, ok.text);
  });

  it('GET /api/clients: только клиенты, по имени, с objectsCount и полями v2', async () => {
    const local = await start({ devLogin: true, publicUrl: PUBLIC_URL });
    try {
      const adm = local.app.createUser({ role: 'admin', name: 'Аааа владелец', email: 'owner@example.com' });
      const ck = await devLogin(local, adm.id);
      for (const name of ['Бекзат', 'Айгерим', 'Виктор']) {
        const r = await local.api('POST', '/api/clients', { name }, { cookie: ck });
        assert.equal(r.status, 201);
      }
      const list0 = await local.api('GET', '/api/clients', undefined, { cookie: ck });
      const aig = list0.body.clients.find((x) => x.name === 'Айгерим');
      await createObject(local, ck, { title: 'Объект 1', clientId: aig.id });
      await createObject(local, ck, { title: 'Объект 2', clientId: aig.id });

      const r = await local.api('GET', '/api/clients', undefined, { cookie: ck });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.clients.map((x) => x.name), ['Айгерим', 'Бекзат', 'Виктор']);
      assert.ok(!r.body.clients.some((x) => x.id === adm.id), 'admin не в списке');
      assert.equal(r.body.clients.find((x) => x.name === 'Айгерим').objectsCount, 2);
      assert.equal(r.body.clients.find((x) => x.name === 'Бекзат').objectsCount, 0);
      for (const cl of r.body.clients) {
        for (const k of CLIENT_KEYS) assert.ok(k in cl, `Client.${k}`);
        assert.ok(!('instagram' in cl), 'поля instagram больше нет');
      }
    } finally {
      await local.close();
    }
  });

  it('PATCH: частично; своя же почта — не конфликт; чужая → 409; lang и notify', async () => {
    const a = (await ctx.api('POST', '/api/clients', { name: 'Пётр', email: 'petr@example.com', phone: '111' }, { cookie })).body.client;
    const b = (await ctx.api('POST', '/api/clients', { name: 'Павел', email: 'pavel@example.com' }, { cookie })).body.client;

    let r = await ctx.api('PATCH', `/api/clients/${a.id}`, { phone: '+7 777 000 00 00' }, { cookie });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.client.phone, '+7 777 000 00 00');
    assert.equal(r.body.client.name, 'Пётр');
    assert.equal(r.body.client.email, 'petr@example.com');
    assert.equal(r.body.client.lang, 'ru');
    assert.equal(r.body.client.notify, true);

    r = await ctx.api('PATCH', `/api/clients/${a.id}`, { lang: 'kk', notify: false }, { cookie });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.client.lang, 'kk');
    assert.equal(r.body.client.notify, false);
    assert.equal(r.body.client.phone, '+7 777 000 00 00');

    r = await ctx.api('PATCH', `/api/clients/${a.id}`, { email: 'PETR@example.com' }, { cookie });
    assert.equal(r.status, 200, `своя почта: ${r.text}`);
    assert.equal(r.body.client.email, 'petr@example.com');

    assertError(await ctx.api('PATCH', `/api/clients/${a.id}`, { email: 'pavel@example.com' }, { cookie }), 409, 'email_taken', 'email');
    assertError(await ctx.api('PATCH', `/api/clients/${a.id}`, { email: 'Owner@example.com' }, { cookie }), 409, 'email_taken', 'email');

    r = await ctx.api('PATCH', `/api/clients/${b.id}`, { name: 'Павел Иванов', email: null }, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.body.client.name, 'Павел Иванов');
    assert.equal(r.body.client.email, null);
    assert.equal(r.body.client.notifyEmail, null);

    assertValidation(await ctx.api('PATCH', `/api/clients/${a.id}`, { name: '' }, { cookie }), 'name');
    assertValidation(await ctx.api('PATCH', `/api/clients/${a.id}`, { email: 'плохо' }, { cookie }), 'email');
    assertValidation(await ctx.api('PATCH', `/api/clients/${a.id}`, { phone: '1'.repeat(31) }, { cookie }), 'phone');
    assertValidation(await ctx.api('PATCH', `/api/clients/${a.id}`, { lang: 'en' }, { cookie }), 'lang');
    assertValidation(await ctx.api('PATCH', `/api/clients/${a.id}`, { notify: 'no' }, { cookie }), 'notify');
    assertError(await ctx.api('PATCH', '/api/clients/999999', { name: 'X' }, { cookie }), 404, 'not_found');
  });

  it('notifyEmail: users.email, иначе почта последнего входа (по last_login_at), иначе null', async () => {
    const r = await ctx.api('POST', '/api/clients', { name: 'Без почты' }, { cookie });
    const cl = r.body.client;
    assert.equal(cl.notifyEmail, null);
    insertIdentity(cl.id, 'google', 'g-nomail-1', 'old.login@gmail.com', '2026-01-01T10:00:00.000Z');
    insertIdentity(cl.id, 'google', 'g-nomail-2', 'new.login@gmail.com', '2026-06-01T10:00:00.000Z');
    const list = await ctx.api('GET', '/api/clients', undefined, { cookie });
    const found = list.body.clients.find((x) => x.id === cl.id);
    assert.equal(found.email, null);
    assert.equal(found.notifyEmail, 'new.login@gmail.com', 'почта последнего входа');

    const p = await ctx.api('PATCH', `/api/clients/${cl.id}`, { email: 'direct@example.com' }, { cookie });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.body.client.notifyEmail, 'direct@example.com', 'users.email важнее личностей');
  });

  it('admin недоступен через /api/clients/:id → 404, данные не меняются', async () => {
    assertError(await ctx.api('PATCH', `/api/clients/${admin.id}`, { name: 'Взлом' }, { cookie }), 404, 'not_found');
    assertError(await ctx.api('POST', `/api/clients/${admin.id}/invite`, undefined, { cookie }), 404, 'not_found');
    assertError(await ctx.api('DELETE', `/api/clients/${admin.id}`, undefined, { cookie }), 404, 'not_found');
    const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.name, 'Азина');
    assert.equal(me.body.user.role, 'admin');
  });

  it('Client.invite — только действующее приглашение: использованное или просроченное → null', async () => {
    const r = await ctx.api('POST', '/api/clients', { name: 'Гульнара' }, { cookie });
    const id = r.body.client.id;
    const hash = sha256hex(tokenOf(r.body.invite.url));
    const inviteOf = async () => (await ctx.api('GET', '/api/clients', undefined, { cookie })).body.clients.find((x) => x.id === id).invite;
    assert.deepEqual(await inviteOf(), { expiresAt: r.body.invite.expiresAt });
    ctx.db.prepare('UPDATE invites SET used_at = ? WHERE token_hash = ?').run(new Date().toISOString(), hash);
    assert.equal(await inviteOf(), null, 'использованное приглашение');
    const n = await ctx.api('POST', `/api/clients/${id}/invite`, undefined, { cookie });
    assert.equal(n.status, 201);
    assert.ok(await inviteOf(), 'новое приглашение');
    ctx.db
      .prepare('UPDATE invites SET expires_at = ? WHERE token_hash = ?')
      .run(new Date(Date.now() - 1000).toISOString(), sha256hex(tokenOf(n.body.invite.url)));
    assert.equal(await inviteOf(), null, 'просроченное приглашение');
  });

  it('новое приглашение заменяет прежнее неиспользованное', async () => {
    const r = await ctx.api('POST', '/api/clients', { name: 'Ерлан' }, { cookie });
    const id = r.body.client.id;
    const oldToken = tokenOf(r.body.invite.url);
    const n = await ctx.api('POST', `/api/clients/${id}/invite`, undefined, { cookie });
    assert.equal(n.status, 201);
    assert.ok(n.body.invite.url.startsWith(`${PUBLIC_URL}/invite/`));
    assert.ok(isIso(n.body.invite.expiresAt));
    const newToken = tokenOf(n.body.invite.url);
    assert.notEqual(newToken, oldToken);
    assert.equal((await ctx.api('GET', `/api/invites/${oldToken}`)).status, 404);
    const ok = await ctx.api('GET', `/api/invites/${newToken}`);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { valid: true, name: 'Ерлан', linkLogin: true });
    assertError(await ctx.api('POST', '/api/clients/999999/invite', undefined, { cookie }), 404, 'not_found');
  });

  it('DELETE клиента: 204; объекты остаются с client=null; сессии, личности, приглашения, просмотры и события удаляются', async () => {
    const r = await ctx.api('POST', '/api/clients', { name: 'Уходящий', email: 'leaving@example.com' }, { cookie });
    const cl = r.body.client;
    const token = tokenOf(r.body.invite.url);
    const obj = await createObject(ctx, cookie, { title: 'Объект уходящего', clientId: cl.id });
    await addEntry(ctx, cookie, obj.id, { kind: 'income', amount: 500, date: TODAY, description: 'Аванс' });
    insertIdentity(cl.id, 'google', 'g-leaving', 'leaving@example.com', null);
    const clientCookie = await devLogin(ctx, cl.id);
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie: clientCookie })).status, 200);
    assert.equal((await ctx.api('GET', `/api/objects/${obj.id}`, undefined, { cookie: clientCookie })).status, 200);
    await eventually(
      () => ctx.db.prepare('SELECT COUNT(*) AS n FROM object_views WHERE user_id = ?').get(cl.id).n >= 1,
      'просмотр объекта клиентом записан в object_views',
    );
    assert.ok(ctx.db.prepare('SELECT COUNT(*) AS n FROM notification_events WHERE client_id = ?').get(cl.id).n >= 1, 'событие записано');

    const d = await ctx.api('DELETE', `/api/clients/${cl.id}`, undefined, { cookie });
    assert.equal(d.status, 204);

    const g = await ctx.api('GET', `/api/objects/${obj.id}`, undefined, { cookie });
    assert.equal(g.status, 200);
    assert.equal(g.body.object.client, null);
    assert.equal(g.body.entries.length, 1, 'записи остаются');
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie: clientCookie })).status, 401);
    assert.equal((await ctx.api('GET', `/api/invites/${token}`)).status, 404);
    for (const [table, col] of [
      ['identities', 'user_id'],
      ['sessions', 'user_id'],
      ['invites', 'user_id'],
      ['object_views', 'user_id'],
      ['notification_events', 'client_id'],
    ]) {
      assert.equal(ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`).get(cl.id).n, 0, table);
    }
    const list = await ctx.api('GET', '/api/clients', undefined, { cookie });
    assert.ok(!list.body.clients.some((x) => x.id === cl.id));
    assertError(await ctx.api('DELETE', `/api/clients/${cl.id}`, undefined, { cookie }), 404, 'not_found');
  });

  it('личности клиента: label — почта, lastLoginAt; отвязка удаляет личность и сессии', async () => {
    const r = await ctx.api('POST', '/api/clients', { name: 'С входами', email: 'withlogins@example.com' }, { cookie });
    const cl = r.body.client;
    const now = new Date().toISOString();
    insertIdentity(cl.id, 'google', 'g-123', 'withlogins@example.com', now);
    insertIdentity(cl.id, 'google', 'g-456', 'second.account@gmail.com', null);
    const clientCookie = await devLogin(ctx, cl.id);

    const list = await ctx.api('GET', '/api/clients', undefined, { cookie });
    const found = list.body.clients.find((x) => x.id === cl.id);
    const byLabel = Object.fromEntries(found.identities.map((i) => [i.label, i]));
    assert.deepEqual(Object.keys(byLabel).sort(), ['second.account@gmail.com', 'withlogins@example.com']);
    assert.ok(found.identities.every((i) => i.provider === 'google'), 'все входы — Google');
    const main = byLabel['withlogins@example.com'];
    const second = byLabel['second.account@gmail.com'];
    assert.equal(main.lastLoginAt, now);
    assert.equal(second.lastLoginAt, null);
    assert.equal(typeof main.id, 'number');

    const d = await ctx.api('DELETE', `/api/clients/${cl.id}/identities/${main.id}`, undefined, { cookie });
    assert.equal(d.status, 204);
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie: clientCookie })).status, 401, 'сессии клиента удалены');
    const list2 = await ctx.api('GET', '/api/clients', undefined, { cookie });
    const after = list2.body.clients.find((x) => x.id === cl.id);
    assert.deepEqual(after.identities.map((i) => i.label), ['second.account@gmail.com']);
    // почта карточки совпадала с почтой отвязанного входа — убрана, иначе он снова привязался бы по почте (§5.1 п. 5.3)
    assert.equal(after.email, null);
    assert.equal(after.notifyEmail, 'second.account@gmail.com', 'письма — на почту оставшегося входа');
    // отвязка входа с другой почтой карточку не трогает
    await ctx.api('PATCH', `/api/clients/${cl.id}`, { email: 'withlogins@example.com' }, { cookie });
    const d2 = await ctx.api('DELETE', `/api/clients/${cl.id}/identities/${second.id}`, undefined, { cookie });
    assert.equal(d2.status, 204);
    const list3 = await ctx.api('GET', '/api/clients', undefined, { cookie });
    assert.equal(list3.body.clients.find((x) => x.id === cl.id).email, 'withlogins@example.com');
    const again = await ctx.api('DELETE', `/api/clients/${cl.id}/identities/${main.id}`, undefined, { cookie });
    assertError(again, 404, 'not_found');

    // личность другого клиента через чужой :id не удаляется
    insertIdentity(cl.id, 'google', 'g-789', 'third@gmail.com', null);
    const third = ctx.db.prepare("SELECT id FROM identities WHERE subject = 'g-789'").get();
    const other = (await ctx.api('POST', '/api/clients', { name: 'Другой' }, { cookie })).body.client;
    const x = await ctx.api('DELETE', `/api/clients/${other.id}/identities/${third.id}`, undefined, { cookie });
    assertError(x, 404, 'not_found');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM identities WHERE id = ?').get(third.id).n, 1);
  });
});

// ---------------------------------------------------------------------------
describe('GET /api/invites/:token', () => {
  let ctx;
  let client;
  before(async () => {
    ctx = await start({ publicUrl: 'https://cabinet.example.kz' });
    client = ctx.app.createUser({ role: 'client', name: 'Гульнара', email: 'gulnara@example.com' });
  });
  after(async () => {
    await ctx.close();
  });

  it('createInvite возвращает {token, url, expiresAt}', () => {
    const inv = ctx.app.createInvite(client.id);
    assert.match(inv.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(inv.url, `https://cabinet.example.kz/invite/${inv.token}`);
    assert.ok(isIso(inv.expiresAt));
  });

  it('действительное → 200 {valid:true, name, linkLogin}, без входа', async () => {
    const inv = ctx.app.createInvite(client.id);
    const r = await ctx.api('GET', `/api/invites/${inv.token}`, undefined, { headers: { 'X-Requested-With': null } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { valid: true, name: 'Гульнара', linkLogin: true });
  });

  it('неизвестное → 404 {valid:false, code:"invite_invalid"}', async () => {
    const r = await ctx.api('GET', `/api/invites/${'x'.repeat(43)}`);
    assertError(r, 404, 'invite_invalid');
    assert.equal(r.body.valid, false);
  });

  it('использованное → 404', async () => {
    const inv = ctx.app.createInvite(client.id);
    ctx.db.prepare('UPDATE invites SET used_at = ? WHERE token_hash = ?').run(new Date().toISOString(), sha256hex(inv.token));
    const r = await ctx.api('GET', `/api/invites/${inv.token}`);
    assertError(r, 404, 'invite_invalid');
    assert.equal(r.body.valid, false);
  });

  it('просроченное → 404', async () => {
    const inv = ctx.app.createInvite(client.id);
    ctx.db
      .prepare('UPDATE invites SET expires_at = ? WHERE token_hash = ?')
      .run(new Date(Date.now() - 1000).toISOString(), sha256hex(inv.token));
    const r = await ctx.api('GET', `/api/invites/${inv.token}`);
    assertError(r, 404, 'invite_invalid');
    assert.equal(r.body.valid, false);
  });
});

// ---------------------------------------------------------------------------
describe('неизвестные пути и нечисловые id', () => {
  let ctx;
  let u;
  let obj;
  before(async () => {
    ctx = await start({ devLogin: true });
    u = await seedUsers(ctx);
    obj = await createObject(ctx, u.adminCookie, { title: 'Квартира' });
  });
  after(async () => {
    await ctx.close();
  });

  it('неизвестный /api путь → 404 JSON not_found', async () => {
    for (const p of ['/api/nope', '/api/objects/1/nope', '/api/auth/nope', '/api/']) {
      const r = await ctx.api('GET', p, undefined, { cookie: u.adminCookie });
      assertError(r, 404, 'not_found');
    }
  });

  it('неизвестный метод → 404 not_found', async () => {
    assertError(await ctx.api('PUT', `/api/objects/${obj.id}`, { title: 'x' }, { cookie: u.adminCookie }), 404, 'not_found');
    assertError(await ctx.api('DELETE', '/api/objects', undefined, { cookie: u.adminCookie }), 404, 'not_found');
  });

  it('нечисловой :id → 404', async () => {
    const c = { cookie: u.adminCookie };
    const cases = [
      ['GET', '/api/objects/abc'],
      ['GET', `/api/objects/${obj.id}abc`],
      ['GET', '/api/objects/1.5'],
      ['PATCH', '/api/objects/abc', { title: 'x' }],
      ['DELETE', '/api/objects/abc'],
      ['GET', '/api/objects/abc/report.pdf'],
      ['POST', '/api/objects/abc/entries', { kind: 'income', amount: 1, date: TODAY, description: 'x' }],
      ['PATCH', '/api/entries/abc', { amount: 1 }],
      ['DELETE', '/api/entries/abc'],
      ['GET', '/api/attachments/abc'],
      ['DELETE', '/api/attachments/abc'],
      ['PATCH', '/api/clients/abc', { name: 'x' }],
      ['DELETE', '/api/clients/abc'],
      ['POST', '/api/clients/abc/invite'],
      ['DELETE', '/api/clients/abc/sessions'],
    ];
    for (const [method, p, body] of cases) {
      const r = await ctx.api(method, p, body, c);
      assert.equal(r.status, 404, `${method} ${p}: ${r.status} ${r.text}`);
    }
  });

  it('API отвечает Cache-Control: no-store', async () => {
    const r = await ctx.api('GET', '/api/objects', undefined, { cookie: u.adminCookie });
    assert.match(r.headers.get('cache-control') || '', /no-store/);
  });
});
