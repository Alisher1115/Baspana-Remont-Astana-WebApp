// Отметки «Новое»: seenAt в GET /api/objects/:id и unseenCount в списке объектов.
// Контракт: docs/SPEC.md (v2) §4 (object_views), §6 «Объекты» (ObjectSummary.unseenCount, seenAt), §8.1, §11 (options.now).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, seedUsers, createObject, addEntry, fakeClock, isIso } from './helpers.js';

const TODAY = '2026-12-18';

describe('просмотры объектов клиентом (§8.1)', () => {
  let ctx;
  let u;
  let clock;
  let obj;
  let other;
  let firstEntry;
  let secondEntry;

  before(async () => {
    clock = fakeClock();
    ctx = await start({ devLogin: true, now: clock.now });
    u = await seedUsers(ctx);
    obj = await createObject(ctx, u.adminCookie, { title: 'Квартира', clientId: u.c1.id });
    other = await createObject(ctx, u.adminCookie, { title: 'Дача', clientId: u.c1.id });
    firstEntry = (await addEntry(ctx, u.adminCookie, obj.id, { kind: 'income', amount: 2_500_000, date: TODAY, description: 'Предоплата' })).entry;
    secondEntry = (await addEntry(ctx, u.adminCookie, obj.id, { kind: 'expense', amount: 1_000_000, date: TODAY, description: 'Сухие смеси' })).entry;
    await addEntry(ctx, u.adminCookie, other.id, { kind: 'income', amount: 500_000, date: TODAY, description: 'Аванс' });
    clock.advance(1);
  });
  after(async () => {
    await ctx.close();
  });

  const clientList = async (cookie = u.c1Cookie) => {
    const r = await ctx.api('GET', '/api/objects', undefined, { cookie });
    assert.equal(r.status, 200, r.text);
    return new Map(r.body.objects.map((o) => [o.id, o]));
  };
  const view = async (id, cookie = u.c1Cookie) => {
    const r = await ctx.api('GET', `/api/objects/${id}`, undefined, { cookie });
    assert.equal(r.status, 200, r.text);
    assert.ok('seenAt' in r.body, 'в ответе есть seenAt');
    return r.body;
  };

  it('не смотрел ни разу → unseenCount = все записи объекта', async () => {
    const list = await clientList();
    assert.equal(list.get(obj.id).unseenCount, 2);
    assert.equal(list.get(other.id).unseenCount, 1);
  });

  it('первый просмотр → seenAt null; второй → время первого просмотра', async () => {
    const firstViewAt = clock.iso();
    const first = await view(obj.id);
    assert.equal(first.seenAt, null);
    assert.equal(first.entries.length, 2, 'записи отдаются как обычно');

    clock.advance(5);
    const second = await view(obj.id);
    assert.ok(isIso(second.seenAt), `seenAt ISO: ${second.seenAt}`);
    assert.equal(second.seenAt, firstViewAt, 'seenAt — предыдущее время просмотра по часам приложения');

    clock.advance(5);
    const third = await view(obj.id);
    assert.ok(Date.parse(third.seenAt) > Date.parse(second.seenAt), 'seenAt сдвигается с каждым просмотром');

    const row = ctx.db.prepare('SELECT seen_at FROM object_views WHERE user_id = ? AND object_id = ?').get(u.c1.id, obj.id);
    assert.ok(row && isIso(row.seen_at), 'object_views хранит время последнего просмотра');
  });

  it('после просмотра unseenCount = 0; другой объект не затронут', async () => {
    const list = await clientList();
    assert.equal(list.get(obj.id).unseenCount, 0);
    assert.equal(list.get(other.id).unseenCount, 1);
  });

  it('новая запись от admin → unseenCount 1; правка старой → 2; удаление новой → 1', async () => {
    clock.advance(1);
    const { entry: fresh } = await addEntry(ctx, u.adminCookie, obj.id, {
      kind: 'expense',
      amount: 300_000,
      date: TODAY,
      description: 'Электрика',
    });
    assert.equal((await clientList()).get(obj.id).unseenCount, 1);

    clock.advance(1);
    const p = await ctx.api('PATCH', `/api/entries/${firstEntry.id}`, { amount: 2_600_000 }, { cookie: u.adminCookie });
    assert.equal(p.status, 200, p.text);
    assert.ok(Date.parse(p.body.entry.updatedAt) > Date.parse(p.body.entry.createdAt), 'updatedAt сдвинулся при правке');
    assert.equal((await clientList()).get(obj.id).unseenCount, 2, 'изменённая запись тоже считается');

    clock.advance(1);
    const d = await ctx.api('DELETE', `/api/entries/${fresh.id}`, undefined, { cookie: u.adminCookie });
    assert.equal(d.status, 200, d.text);
    assert.equal((await clientList()).get(obj.id).unseenCount, 1, 'удалённые записи не считаются');

    clock.advance(1);
    const seen = await view(obj.id);
    const changed = seen.entries.filter((e) => Date.parse(e.updatedAt) > Date.parse(seen.seenAt));
    assert.deepEqual(changed.map((e) => e.id), [firstEntry.id], 'по seenAt/updatedAt интерфейс находит изменённую запись');
    assert.ok(Date.parse(changed[0].createdAt) <= Date.parse(seen.seenAt), 'создана до просмотра → «Изменено», а не «Новое»');
    assert.ok(seen.entries.some((e) => e.id === secondEntry.id && Date.parse(e.updatedAt) <= Date.parse(seen.seenAt)));
    assert.equal((await clientList()).get(obj.id).unseenCount, 0);
  });

  it('просмотры у каждого пользователя свои: admin видит unseenCount 0 и свой seenAt', async () => {
    const adminList = await clientList(u.adminCookie);
    for (const o of adminList.values()) assert.equal(o.unseenCount, 0, `admin, объект ${o.id}`);
    const a1 = await view(obj.id, u.adminCookie);
    assert.equal(a1.seenAt, null, 'admin ещё не открывал объект');
    clock.advance(1);
    const a2 = await view(obj.id, u.adminCookie);
    assert.ok(isIso(a2.seenAt));
    clock.advance(1);
    await addEntry(ctx, u.adminCookie, obj.id, { kind: 'income', amount: 1, date: TODAY, description: 'Новая' });
    for (const o of (await clientList(u.adminCookie)).values()) assert.equal(o.unseenCount, 0, 'admin: всегда 0');
    assert.equal((await clientList()).get(obj.id).unseenCount, 1, 'просмотр admin не гасит отметки клиента');
  });
});
