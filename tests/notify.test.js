// Уведомления клиенту: очередь событий, сводки по почте (подменный mailer и часы), схлопывание,
// язык письма, получатель, повторы, outbox, отписка (/notify/off).
// Контракт: docs/SPEC.md (v2) §4 (notification_events), §5.4, §8.2, §10, §11 (mailer, now, runNotifications).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  start,
  devLogin,
  createObject,
  addEntry,
  uploadPhoto,
  logoJpeg,
  jpegVariant,
  fakeClock,
  fakeMailer,
  header,
  normSpaces,
  sha256hex,
  sha256b64url,
  isIso,
  assertSecurityHeaders,
} from './helpers.js';

const PUBLIC_URL = 'https://cabinet.example.kz';
const TODAY = '2026-12-18';
const KAZAKH_LETTERS = /[әғқңөұүһіӘҒҚҢӨҰҮҺІ]/u;

/** Приложение с управляемыми часами и подменным mailer (mailer: null — без mailer, режим outbox). */
async function setup(t, opts = {}) {
  const clock = fakeClock();
  const { mailer: mailerOpt, ...rest } = opts;
  const mailer = mailerOpt === null ? null : fakeMailer();
  const ctx = await start({ devLogin: true, publicUrl: PUBLIC_URL, now: clock.now, ...(mailer ? { mailer } : {}), ...rest });
  t.after(ctx.close);
  const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'azina@example.com' });
  const adminCookie = await devLogin(ctx, admin.id);
  let n = 0;
  const e = {
    ctx,
    clock,
    mailer,
    admin,
    adminCookie,
    client(over = {}) {
      n += 1;
      return ctx.app.createUser({ role: 'client', name: 'Айгерим', email: `client${n}.mail@example.com`, ...over });
    },
    object: (body) => createObject(ctx, adminCookie, body),
    entry: async (objectId, body) =>
      (await addEntry(ctx, adminCookie, objectId, { kind: 'expense', amount: 100_000, date: TODAY, description: 'Плитка', ...body })).entry,
    async patch(entryId, body) {
      const r = await ctx.api('PATCH', `/api/entries/${entryId}`, body, { cookie: adminCookie });
      assert.equal(r.status, 200, `PATCH записи: ${r.status} ${r.text}`);
      return r.body.entry;
    },
    async del(entryId) {
      const r = await ctx.api('DELETE', `/api/entries/${entryId}`, undefined, { cookie: adminCookie });
      assert.equal(r.status, 200, `DELETE записи: ${r.status} ${r.text}`);
    },
    events: () => ctx.db.prepare('SELECT * FROM notification_events ORDER BY id').all(),
    async run() {
      const r = await ctx.app.runNotifications();
      assert.ok(r && typeof r === 'object', 'runNotifications() → {sent, skipped, failed}');
      for (const k of ['sent', 'skipped', 'failed']) assert.equal(typeof r[k], 'number', `runNotifications().${k}`);
      return r;
    },
    to: (user) => (mailer ? mailer.sent.filter((m) => String(m.to).toLowerCase().includes(String(user.email).toLowerCase())) : []),
    notifyOf: (user) => ctx.db.prepare('SELECT notify FROM users WHERE id = ?').get(user.id).notify,
  };
  return e;
}

const textOf = (msg) => normSpaces(msg.text);

function unsubscribeUrl(msg) {
  const v = header(msg.headers, 'List-Unsubscribe');
  assert.ok(v, 'заголовок List-Unsubscribe передан mailer');
  const m = /<(https?:[^>]+)>/.exec(String(v));
  assert.ok(m, `List-Unsubscribe: <URL>, получено ${v}`);
  return new URL(m[1]);
}

/** Шлёт клиенту одно письмо и возвращает токен отписки из List-Unsubscribe. */
async function tokenFor(e, client) {
  const o = await e.object({ title: `Квартира ${client.id}`, clientId: client.id });
  await e.entry(o.id, { kind: 'income', amount: 500_000, description: 'Аванс' });
  e.clock.advance(10);
  await e.run();
  const msgs = e.to(client);
  assert.equal(msgs.length, 1, 'письмо клиенту отправлено');
  const token = unsubscribeUrl(msgs[0]).searchParams.get('t');
  assert.ok(token, 'токен в ссылке отписки');
  return token;
}

const unescapeHtml = (s) =>
  String(s).replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function attrsOf(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    out[m[1].toLowerCase()] = unescapeHtml(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return out;
}

/** Разбирает форму со страницы отписки: {method, action, fields}. */
function parseForm(html) {
  const f = /<form\b[^>]*>/i.exec(html);
  assert.ok(f, 'на странице есть <form>');
  const form = attrsOf(f[0]);
  const fields = {};
  const rest = html.slice(f.index);
  for (const m of rest.matchAll(/<(input|button)\b[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    if (a.name && (m[1].toLowerCase() === 'input' ? (a.type || 'text').toLowerCase() === 'hidden' : false)) fields[a.name] = a.value ?? '';
  }
  return { method: (form.method || 'get').toLowerCase(), action: form.action ?? '', fields };
}

async function htmlResponse(res) {
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

function assertHtmlPage(r, what) {
  assert.match(r.headers.get('content-type') || '', /^text\/html/, `${what}: HTML, а не JSON`);
  let isJson = true;
  try {
    JSON.parse(r.text);
  } catch {
    isJson = false;
  }
  assert.equal(isJson, false, `${what}: тело не JSON`);
  assertSecurityHeaders(r.headers, what);
  assert.match(r.headers.get('cache-control') || '', /no-store/, `${what}: Cache-Control no-store`);
}

// ---------------------------------------------------------------------------
describe('очередь событий (§8.2)', () => {
  it('события только для объектов с клиентом; типы, снимки, часы приложения', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const noClient = await e.object({ title: 'Без клиента' });
    await e.entry(noClient.id, { kind: 'income', amount: 1000, description: 'Аванс' });
    assert.equal(e.events().length, 0, 'у объекта без клиента событий нет');

    const o = await e.object({ title: 'Квартира', clientId: c.id });
    const entry = await e.entry(o.id, { kind: 'expense', amount: 1_000_000, description: 'Сухие смеси' });
    let ev = e.events();
    assert.equal(ev.length, 1);
    assert.equal(ev[0].type, 'entry_created');
    assert.equal(ev[0].client_id, c.id);
    assert.equal(ev[0].object_id, o.id);
    assert.equal(ev[0].entry_id, entry.id);
    assert.equal(ev[0].status, 'pending');
    assert.equal(ev[0].attempts, 0);
    assert.equal(ev[0].created_at, e.clock.iso(), 'created_at — по часам приложения (options.now)');
    const snap = JSON.parse(ev[0].payload).entry;
    assert.deepEqual(
      { kind: snap.kind, amount: snap.amount, date: snap.date, description: snap.description },
      { kind: 'expense', amount: 1_000_000, date: TODAY, description: 'Сухие смеси' },
      'снимок записи {kind, amount, date, description}',
    );

    e.clock.advance(1);
    await e.patch(entry.id, { amount: 1_200_000 });
    ev = e.events();
    assert.equal(ev.length, 2);
    assert.equal(ev[1].type, 'entry_updated');
    const upd = JSON.parse(ev[1].payload);
    assert.equal(upd.before.amount, 1_000_000, 'снимок before');
    assert.equal(upd.entry.amount, 1_200_000, 'снимок entry');
    assert.equal(upd.entry.description, 'Сухие смеси');

    const up = await uploadPhoto(e.ctx, entry.id, logoJpeg(), { cookie: e.adminCookie });
    assert.equal(up.status, 201, up.text);
    ev = e.events();
    assert.equal(ev.length, 3);
    assert.equal(ev[2].type, 'photo_added');
    const ph = JSON.parse(ev[2].payload);
    assert.equal(ph.entry.description, 'Сухие смеси');
    assert.equal(typeof ph.photos, 'number');
    assert.ok(ph.photos >= 1);

    const d = await e.ctx.api('DELETE', `/api/attachments/${up.body.attachment.id}`, undefined, { cookie: e.adminCookie });
    assert.equal(d.status, 204);
    assert.equal(e.events().length, 3, 'удаление фото события не создаёт');

    await e.del(entry.id);
    ev = e.events();
    assert.equal(ev.length, 4);
    assert.equal(ev[3].type, 'entry_deleted');
    assert.equal(ev[3].entry_id, entry.id);
    assert.equal(JSON.parse(ev[3].payload).entry.amount, 1_200_000);
    assert.ok(ev.every((x) => x.status === 'pending'));
    assert.equal(e.mailer.calls, 0, 'письма сами по себе не уходят');
  });

  it('удаление объекта удаляет его события', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, {});
    assert.equal(e.events().length, 1);
    const d = await e.ctx.api('DELETE', `/api/objects/${o.id}`, undefined, { cookie: e.adminCookie });
    assert.equal(d.status, 204);
    assert.equal(e.events().length, 0);
  });
});

// ---------------------------------------------------------------------------
describe('рассылка сводок (§8.2)', () => {
  it('письмо — не раньше NOTIFY_DELAY_MINUTES (10) после последнего изменения, один раз', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, {});

    e.clock.advance(9);
    const r0 = await e.run();
    assert.equal(r0.sent, 0);
    assert.equal(e.mailer.calls, 0, 'через 9 минут письма нет');
    assert.ok(e.events().every((x) => x.status === 'pending'));

    e.clock.advance(1);
    const r1 = await e.run();
    assert.ok(r1.sent > 0, 'через 10 минут сводка уходит');
    assert.equal(e.mailer.sent.length, 1);
    const ev = e.events();
    assert.ok(ev.every((x) => x.status === 'sent'), 'события помечены sent');
    assert.ok(ev.every((x) => isIso(x.sent_at)), 'sent_at заполнен');

    e.clock.advance(30);
    await e.run();
    assert.equal(e.mailer.sent.length, 1, 'повторно не отправляется');
  });

  it('notifyDelayMinutes / notifyMaxDelayMinutes берутся из options', async (t) => {
    const e = await setup(t, { notifyDelayMinutes: 2, notifyMaxDelayMinutes: 5 });
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, {});
    e.clock.advance(1);
    await e.run();
    assert.equal(e.mailer.calls, 0);
    e.clock.advance(1);
    await e.run();
    assert.equal(e.mailer.sent.length, 1, 'через 2 минуты тишины');
  });

  it('каждое изменение откладывает сводку, но не дольше NOTIFY_MAX_DELAY_MINUTES (60) от первого', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, { description: 'Запись 0' });
    for (let i = 1; i <= 6; i++) {
      e.clock.advance(9); // 9, 18, … 54 минут
      await e.entry(o.id, { description: `Запись ${i}` });
      await e.run();
      assert.equal(e.mailer.calls, 0, `минута ${i * 9}: тишины < 10 минут и с первого < 60`);
    }
    e.clock.advance(5); // 59
    await e.run();
    assert.equal(e.mailer.calls, 0, 'минута 59 — ещё рано');
    e.clock.advance(1); // 60
    await e.run();
    assert.equal(e.mailer.sent.length, 1, 'минута 60 — сводка уходит, хотя тишины всего 6 минут');
    const text = textOf(e.mailer.sent[0]);
    for (let i = 0; i <= 6; i++) assert.ok(text.includes(`Запись ${i}`), `в сводке есть «Запись ${i}»`);
    assert.ok(e.events().every((x) => x.status === 'sent'));
  });

  it('одно письмо на клиента по всем его объектам; другому клиенту — своё', async (t) => {
    const e = await setup(t);
    const c1 = e.client({ name: 'Айгерим' });
    const c2 = e.client({ name: 'Бекзат' });
    const a = await e.object({ title: 'Квартира на Есиле', clientId: c1.id });
    const b = await e.object({ title: 'Дача в Косшы', clientId: c1.id });
    const x = await e.object({ title: 'Офис на Сарыарке', clientId: c2.id });
    await e.entry(a.id, { description: 'Плитка' });
    await e.entry(b.id, { description: 'Кирпич' });
    await e.entry(x.id, { description: 'Краска' });
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.sent.length, 2, 'два клиента — два письма');
    const [m1] = e.to(c1);
    const [m2] = e.to(c2);
    assert.ok(m1 && m2, 'каждому клиенту — своё письмо');
    assert.equal(m1.subject, 'Baspana Remont Astana: изменения по вашим объектам');
    assert.equal(m2.subject, 'Baspana Remont Astana: изменения по объекту «Офис на Сарыарке»');
    const t1 = textOf(m1);
    assert.ok(t1.includes('Квартира на Есиле') && t1.includes('Дача в Косшы'), 'оба объекта в одном письме');
    assert.ok(!t1.includes('Офис на Сарыарке'), 'чужой объект не попадает в письмо');
    assert.ok(!textOf(m2).includes('Квартира на Есиле'));
  });

  it('содержимое письма на русском: тема, строки, итоги, ссылки, List-Unsubscribe', async (t) => {
    const e = await setup(t);
    const c = e.client({ name: 'Айгерим', email: 'aigerim@example.com' });
    const o = await e.object({ title: 'Квартира на Есиле', clientId: c.id });
    await e.entry(o.id, { kind: 'income', amount: 2_500_000, date: TODAY, description: 'Предоплата' });
    await e.entry(o.id, { kind: 'expense', amount: 1_000_000, date: TODAY, description: 'Сухие смеси' });
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.sent.length, 1);
    const msg = e.mailer.sent[0];
    assert.ok(String(msg.to).includes('aigerim@example.com'), `to: ${msg.to}`);
    assert.equal(msg.subject, 'Baspana Remont Astana: изменения по объекту «Квартира на Есиле»');
    assert.equal(typeof msg.text, 'string');
    assert.equal(typeof msg.html, 'string');

    const text = textOf(msg);
    assert.ok(text.includes('Айгерим'), 'приветствие по имени');
    assert.match(text, /\+\s*2 500 000 ₸\s*—\s*Предоплата,\s*18\.12\.2026/, 'строка дохода');
    assert.match(text, /-\s*1 000 000 ₸\s*—\s*Сухие смеси,\s*18\.12\.2026/, 'строка расхода');
    for (const w of ['Внесено', 'Потрачено', 'Остаток']) assert.ok(text.includes(w), `итог «${w}»`);
    assert.ok(text.includes('1 500 000 ₸'), 'текущий остаток');
    assert.ok(text.includes(`${PUBLIC_URL}/objects/${o.id}`), 'ссылка на объект в кабинете');
    assert.ok(text.includes('Отключить уведомления'), 'строка про отписку');

    const unsub = unsubscribeUrl(msg);
    assert.equal(unsub.origin + unsub.pathname, `${PUBLIC_URL}/notify/off`);
    const token = unsub.searchParams.get('t');
    assert.match(token || '', /^[A-Za-z0-9_-]{20,}$/, 'токен отписки');
    assert.ok(text.includes(unsub.href) || msg.text.includes(`/notify/off?t=${token}`), 'ссылка отписки в тексте письма');
    assert.equal(header(msg.headers, 'List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
    const hash = e.ctx.db.prepare('SELECT notify_token_hash FROM users WHERE id = ?').get(c.id).notify_token_hash;
    assert.ok([sha256hex(token), sha256b64url(token)].includes(hash), 'в БД — sha256 токена отписки, не сам токен');

    assert.ok(msg.html.includes('Квартира на Есиле'));
    assert.ok(msg.html.includes(`${PUBLIC_URL}/objects/${o.id}`), 'кнопка-ссылка в HTML');
    assert.ok(normSpaces(msg.html).includes('Открыть в кабинете'));
  });

  it('внизу — «добавьте <адрес From> в контакты», если mailer сообщает адрес отправителя; иначе строки нет', async (t) => {
    const e = await setup(t);
    const a = e.client({ email: 'a@example.com' });
    const b = e.client({ email: 'b@example.com', lang: 'kk' });
    const oa = await e.object({ title: 'Квартира', clientId: a.id });
    await e.entry(oa.id, { description: 'Плитка' });
    e.clock.advance(10);
    await e.run();
    assert.ok(!textOf(e.to(a)[0]).includes('«Спам»'), 'адрес отправителя неизвестен — строки нет');

    e.mailer.senderEmail = 'office@example.kz';
    const ob = await e.object({ title: 'Үй', clientId: b.id });
    await e.entry(ob.id, { description: 'Плитка' });
    e.clock.advance(10);
    await e.run();
    const [msg] = e.to(b);
    const line = 'Хаттар «Спам» қалтасына түспеуі үшін office@example.kz мекенжайын контактілерге қосыңыз.';
    assert.ok(textOf(msg).includes(line), textOf(msg));
    assert.ok(normSpaces(msg.html).includes(line));
  });

  it('данные в HTML-версии экранируются', async (t) => {
    const e = await setup(t);
    const c = e.client({ name: 'Айгерим <i>' });
    const o = await e.object({ title: 'Дом <script>alert(1)</script>', clientId: c.id });
    await e.entry(o.id, { description: 'Клей "Ceresit" <b>CM-11</b> & затирка' });
    e.clock.advance(10);
    await e.run();
    const { html } = e.mailer.sent[0];
    assert.ok(!html.includes('<script>alert(1)</script>'), 'название объекта не вставлено как HTML');
    assert.ok(!html.includes('<b>CM-11</b>'), 'описание не вставлено как HTML');
    assert.ok(!html.includes('Айгерим <i>'), 'имя не вставлено как HTML');
    assert.ok(html.includes('&lt;script&gt;') && html.includes('&lt;b&gt;CM-11&lt;/b&gt;'), 'данные экранированы');
  });

  it('photo_added: строка расхода с числом фото «(2 фото)»', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    const entry = await e.entry(o.id, { kind: 'expense', amount: 1_000_000, description: 'Сухие смеси' });
    for (const tag of ['p1', 'p2']) {
      const r = await uploadPhoto(e.ctx, entry.id, jpegVariant(tag), { cookie: e.adminCookie });
      assert.equal(r.status, 201, r.text);
    }
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.sent.length, 1);
    assert.match(textOf(e.mailer.sent[0]), /Сухие смеси[^\n]*\(2 фото\)/);
  });
});

// ---------------------------------------------------------------------------
describe('схлопывание событий по записи (§8.2)', () => {
  it('создана, затем изменена → одна строка «новая» с итоговыми данными', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    const entry = await e.entry(o.id, { kind: 'expense', amount: 100_000, description: 'Черновик' });
    e.clock.advance(2);
    await e.patch(entry.id, { amount: 150_000, description: 'Сухие смеси' });
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.sent.length, 1);
    const text = textOf(e.mailer.sent[0]);
    assert.match(text, /-\s*150 000 ₸\s*—\s*Сухие смеси/, 'строка с итоговыми данными');
    assert.ok(!text.includes('Черновик'), 'промежуточные данные не показываются');
    assert.ok(!text.includes('100 000'), 'старая сумма не показывается');
    assert.ok(!text.includes('Изменено'), 'не «Изменено», а новая запись');
    assert.ok(e.events().every((x) => x.status === 'sent'));
  });

  it('создана и удалена → письма нет, события skipped', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    const entry = await e.entry(o.id, { description: 'Ошибочная запись' });
    e.clock.advance(1);
    await e.del(entry.id);
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.calls, 0, 'писать нечего — письма нет');
    const ev = e.events();
    assert.equal(ev.length, 2);
    assert.ok(ev.every((x) => x.status === 'skipped'), `статусы: ${ev.map((x) => x.status)}`);
  });

  it('изменена несколько раз → «Изменено: было (первое before) → стало (последнее)»', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    const entry = await e.entry(o.id, { kind: 'expense', amount: 100_000, description: 'Плитка' });
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.sent.length, 1, 'первая сводка — о новой записи');

    e.clock.advance(1);
    await e.patch(entry.id, { amount: 200_000 });
    e.clock.advance(1);
    await e.patch(entry.id, { amount: 300_000 });
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.sent.length, 2);
    const text = textOf(e.mailer.sent[1]);
    assert.ok(text.includes('Изменено'), 'строка «Изменено»');
    assert.match(text, /было[\s\S]*100 000[\s\S]*стало[\s\S]*300 000/, 'было — первое before, стало — последнее');
    assert.ok(!text.includes('200 000'), 'промежуточное значение не показывается');
  });

  it('изменена, затем удалена → «Удалено»', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    const entry = await e.entry(o.id, { kind: 'expense', amount: 100_000, description: 'Доставка' });
    e.clock.advance(10);
    await e.run();
    e.clock.advance(1);
    await e.patch(entry.id, { amount: 120_000 });
    await e.del(entry.id);
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.sent.length, 2);
    const text = textOf(e.mailer.sent[1]);
    assert.ok(text.includes('Удалено'), 'строка «Удалено»');
    assert.ok(text.includes('Доставка'));
    assert.ok(!text.includes('Изменено'));
  });
});

// ---------------------------------------------------------------------------
describe('получатель и язык (§8.2, §10)', () => {
  it('клиент с lang=kk получает письмо на казахском', async (t) => {
    const e = await setup(t);
    const c = e.client({ name: 'Ерлан', lang: 'kk' });
    const o = await e.object({ title: 'Highvill 12', clientId: c.id });
    await e.entry(o.id, { kind: 'income', amount: 2_500_000, description: 'Prepayment' });
    await e.entry(o.id, { kind: 'expense', amount: 1_000_000, description: 'Dry mix' });
    e.clock.advance(10);
    await e.run();
    const [msg] = e.to(c);
    assert.ok(msg, 'письмо отправлено');
    assert.ok(msg.subject.includes('Baspana Remont Astana'), `тема: ${msg.subject}`);
    assert.ok(msg.subject.includes('Highvill 12'), 'название объекта в теме');
    assert.ok(!/изменения/i.test(msg.subject), `тема не на русском: ${msg.subject}`);
    assert.match(msg.subject, KAZAKH_LETTERS, `тема на казахском: ${msg.subject}`);
    const text = textOf(msg);
    assert.ok(text.includes('Ерлан'));
    for (const w of [/төленді/iu, /жұмсалды/iu, /қалдық/iu]) assert.match(text, w, 'итоги — термины из глоссария §10');
    assert.ok(!/Внесено|Потрачено|Остаток/.test(text), 'русских подписей нет');
  });

  it('notify = false → события skipped, письма нет', async (t) => {
    const e = await setup(t);
    const c = e.client({ notify: false });
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, {});
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.calls, 0);
    const ev = e.events();
    assert.ok(ev.length >= 1, 'событие записано (у объекта есть клиент)');
    assert.ok(ev.every((x) => x.status === 'skipped'), `статусы: ${ev.map((x) => x.status)}`);
  });

  it('нет ни users.email, ни почты входа → skipped', async (t) => {
    const e = await setup(t);
    const c = e.client({ email: undefined, name: 'Без почты' });
    assert.equal(c.email, null);
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, {});
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.calls, 0);
    assert.ok(e.events().every((x) => x.status === 'skipped'));
  });

  it('без users.email письмо уходит на почту последнего входа (по last_login_at)', async (t) => {
    const e = await setup(t);
    const c = e.client({ email: undefined, name: 'Скрытая почта' });
    const ins = e.ctx.db.prepare(
      'INSERT INTO identities (user_id, provider, subject, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    ins.run(c.id, 'google', 'g-old', 'old.login@gmail.com', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    ins.run(c.id, 'google', 'g-new', 'new.login@gmail.com', '2026-02-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, {});
    e.clock.advance(10);
    await e.run();
    assert.equal(e.mailer.sent.length, 1);
    const to = String(e.mailer.sent[0].to);
    assert.ok(to.includes('new.login@gmail.com'), `to: ${to}`);
    assert.ok(!to.includes('old.login@gmail.com'));
  });

  it('users.email важнее почты входа', async (t) => {
    const e = await setup(t);
    const c = e.client({ email: 'main@example.com' });
    e.ctx.db
      .prepare('INSERT INTO identities (user_id, provider, subject, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.id, 'google', 'g-1', 'other@gmail.com', '2026-01-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, {});
    e.clock.advance(10);
    await e.run();
    assert.ok(String(e.mailer.sent[0].to).includes('main@example.com'));
  });
});

// ---------------------------------------------------------------------------
describe('ошибки отправки и outbox (§8.2)', () => {
  it('mailer бросает ошибку → pending и attempts + 1; после 5 неудач → failed', async (t) => {
    const e = await setup(t);
    e.mailer.fail = new Error('SMTP недоступен');
    const c = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, {});
    e.clock.advance(10);
    for (let k = 1; k <= 4; k++) {
      await assert.doesNotReject(e.run(), 'runNotifications не падает из-за ошибки отправки');
      const ev = e.events();
      assert.ok(ev.every((x) => x.status === 'pending'), `попытка ${k}: pending`);
      assert.ok(ev.every((x) => x.attempts === k), `попытка ${k}: attempts = ${ev.map((x) => x.attempts)}`);
      e.clock.advance(1);
    }
    const r = await e.run();
    const ev = e.events();
    assert.ok(ev.every((x) => x.status === 'failed'), `после 5 неудач — failed: ${ev.map((x) => x.status)}`);
    assert.ok(ev.every((x) => x.attempts === 5));
    assert.ok(r.failed > 0, 'runNotifications().failed');
    assert.equal(e.mailer.calls, 5);

    e.mailer.fail = null;
    e.clock.advance(30);
    await e.run();
    assert.equal(e.mailer.sent.length, 0, 'failed больше не отправляются');
  });

  it('без mailer и SMTP письмо пишется файлом .eml в outboxDir', async (t) => {
    const e = await setup(t, { mailer: null });
    const c = e.client({ name: 'Айгерим', email: 'aigerim@example.com' });
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.entry(o.id, { kind: 'income', amount: 2_500_000, description: 'Предоплата' });
    e.clock.advance(10);
    await e.run();
    const files = fs.readdirSync(e.ctx.outboxDir).filter((f) => f.endsWith('.eml'));
    assert.equal(files.length, 1, `в outboxDir одно письмо: ${fs.readdirSync(e.ctx.outboxDir)}`);
    assert.ok(e.events().every((x) => x.status === 'sent'), 'письмо в outbox считается отправленным');

    const eml = fs.readFileSync(path.join(e.ctx.outboxDir, files[0]), 'utf8');
    const split = eml.search(/\r?\n\r?\n/);
    assert.ok(split > 0, 'есть заголовки и тело');
    const head = eml.slice(0, split).replace(/\r?\n[ \t]+/g, ' ');
    assert.match(head, /^To:.*aigerim@example\.com/im);
    assert.match(head, /^MIME-Version:\s*1\.0/im);
    assert.match(head, /^Date:\s*\S/im);
    assert.match(head, /^Message-ID:\s*<[^>]+>/im);
    assert.match(head, /^Content-Type:\s*multipart\/alternative/im);
    assert.match(head, /^List-Unsubscribe:\s*<https:\/\/cabinet\.example\.kz\/notify\/off\?t=[^>]+>/im);
    assert.match(head, /^List-Unsubscribe-Post:\s*List-Unsubscribe=One-Click/im);
    const subj = /^Subject:\s*(.*)$/im.exec(head);
    assert.ok(subj, 'Subject');
    assert.match(subj[1], /=\?UTF-8\?B\?/i, 'тема в RFC 2047 (UTF-8 base64)');
    const bytes = [];
    for (const m of subj[1].matchAll(/=\?UTF-8\?B\?([^?]*)\?=/gi)) bytes.push(Buffer.from(m[1], 'base64'));
    assert.equal(Buffer.concat(bytes).toString('utf8'), 'Baspana Remont Astana: изменения по объекту «Квартира»');

    const boundary = /boundary="?([^";\s]+)"?/i.exec(head)?.[1];
    assert.ok(boundary, 'boundary в Content-Type');
    const parts = eml
      .slice(split)
      .split(`--${boundary}`)
      .slice(1)
      .filter((p) => !p.startsWith('--'));
    const decoded = {};
    for (const p of parts) {
      const i = p.search(/\r?\n\r?\n/);
      const ph = p.slice(0, i);
      const body = p.slice(i).trim();
      const type = /Content-Type:\s*([^;\s]+)/i.exec(ph)?.[1]?.toLowerCase();
      assert.match(ph, /Content-Transfer-Encoding:\s*base64/i, 'тело в base64');
      decoded[type] = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
    }
    assert.ok(decoded['text/plain'], 'есть text/plain');
    assert.ok(decoded['text/html'], 'есть text/html');
    assert.ok(decoded['text/plain'].includes('Айгерим'), 'текст письма в UTF-8');
    assert.ok(normSpaces(decoded['text/plain']).includes('2 500 000 ₸'));
    assert.match(decoded['text/html'], /<[a-z]/i);
  });
});

// ---------------------------------------------------------------------------
describe('отписка /notify/off (§8.2)', () => {
  it('GET показывает HTML-страницу с формой POST и ничего не меняет', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const token = await tokenFor(e, c);
    const r = await htmlResponse(await e.ctx.get(`/notify/off?t=${encodeURIComponent(token)}`));
    assert.equal(r.status, 200);
    assertHtmlPage(r, 'GET /notify/off');
    const form = parseForm(r.text);
    assert.equal(form.method, 'post');
    assert.equal(new URL(form.action || '/notify/off', e.ctx.base).pathname, '/notify/off');
    assert.ok(Object.values(form.fields).includes(token) || form.action.includes(token), 'токен в скрытом поле');
    assert.ok(r.text.includes('Отключить уведомления'), 'кнопка «Отключить уведомления»');
    assert.equal(e.notifyOf(c), 1, 'GET ничего не меняет');
  });

  it('POST формы отключает письма: notify = 0, страница «Уведомления отключены»', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const token = await tokenFor(e, c);
    const page = await htmlResponse(await e.ctx.get(`/notify/off?t=${encodeURIComponent(token)}`));
    const form = parseForm(page.text);
    const res = await fetch(new URL(form.action || '/notify/off', `${e.ctx.base}/notify/off`).href.replace(PUBLIC_URL, e.ctx.base), {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: e.ctx.base },
      body: new URLSearchParams(form.fields).toString(),
    });
    const r = await htmlResponse(res);
    assert.equal(r.status, 200, r.text.slice(0, 300));
    assertHtmlPage(r, 'POST /notify/off');
    assert.ok(r.text.includes('Уведомления отключены'), 'подтверждение отключения');
    assert.equal(e.notifyOf(c), 0);

    const cookie = await devLogin(e.ctx, c.id);
    const me = await e.ctx.api('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(me.body.user.notify, false);

    // дальше письма не приходят
    const o = await e.object({ title: 'Ещё объект', clientId: c.id });
    await e.entry(o.id, {});
    e.clock.advance(10);
    await e.run();
    assert.equal(e.to(c).length, 1, 'после отписки новых писем нет');
  });

  it('One-Click (RFC 8058): POST на URL из List-Unsubscribe с телом List-Unsubscribe=One-Click', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const token = await tokenFor(e, c);
    const res = await fetch(`${e.ctx.base}/notify/off?t=${encodeURIComponent(token)}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
    await res.arrayBuffer();
    assert.ok(res.status >= 200 && res.status < 300, `статус ${res.status}`);
    assert.equal(e.notifyOf(c), 0);
  });

  it('ссылка из прошлого письма работает и после новых писем (List-Unsubscribe, RFC 8058)', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const other = e.client();
    const o = await e.object({ title: 'Квартира', clientId: c.id });
    await e.object({ title: 'Дача', clientId: other.id }).then((x) => e.entry(x.id, { description: 'Краска' }));
    await e.entry(o.id, { description: 'Первая' });
    e.clock.advance(10);
    await e.run();
    await e.entry(o.id, { description: 'Вторая' });
    e.clock.advance(10);
    await e.run();
    await e.entry(o.id, { description: 'Третья' });
    e.clock.advance(10);
    await e.run();
    const msgs = e.to(c);
    assert.equal(msgs.length, 3, 'три сводки клиенту');
    const first = unsubscribeUrl(msgs[0]);
    const token = first.searchParams.get('t');
    assert.ok(msgs[0].text.includes(`/notify/off?t=${token}`), 'та же ссылка в подвале письма');
    for (const m of msgs.slice(1)) assert.equal(unsubscribeUrl(m).href, first.href, 'во всех письмах одна и та же ссылка отписки');
    assert.notEqual(unsubscribeUrl(e.to(other)[0]).searchParams.get('t'), token, 'у другого клиента — свой токен');

    const page = await e.ctx.get(`/notify/off?t=${encodeURIComponent(token)}`);
    await page.arrayBuffer();
    assert.equal(page.status, 200, 'GET по ссылке из первого письма — страница подтверждения');
    const res = await fetch(`${e.ctx.base}/notify/off?t=${encodeURIComponent(token)}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
    await res.arrayBuffer();
    assert.equal(res.status, 200, 'One-Click по ссылке из первого письма');
    assert.equal(e.notifyOf(c), 0, 'уведомления отключены');
    assert.equal(e.notifyOf(other), 1, 'другой клиент не затронут');
  });

  it('неверный токен → HTML-страница «недействительно» (200/400), ничего не меняется', async (t) => {
    const e = await setup(t);
    const c = e.client();
    const token = await tokenFor(e, c);
    const bad = 'x'.repeat(43);
    const variants = [
      () => e.ctx.get(`/notify/off?t=${bad}`),
      () => e.ctx.get('/notify/off'),
      () =>
        fetch(`${e.ctx.base}/notify/off`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ t: bad, token: bad }).toString(),
        }),
      () =>
        fetch(`${e.ctx.base}/notify/off?t=${bad}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'List-Unsubscribe=One-Click',
        }),
      () =>
        fetch(`${e.ctx.base}/notify/off?t=${encodeURIComponent(token.slice(0, -2))}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'List-Unsubscribe=One-Click',
        }),
    ];
    for (const [i, send] of variants.entries()) {
      const r = await htmlResponse(await send());
      assert.ok([200, 400].includes(r.status), `вариант ${i}: статус ${r.status}`);
      assertHtmlPage(r, `вариант ${i}`);
    }
    assert.equal(e.notifyOf(c), 1, 'notify не изменился');
  });

  it('страница отписки — на языке клиента (kk)', async (t) => {
    const e = await setup(t);
    const c = e.client({ lang: 'kk', name: 'Ерлан' });
    const token = await tokenFor(e, c);
    const r = await htmlResponse(await e.ctx.get(`/notify/off?t=${encodeURIComponent(token)}`));
    assert.equal(r.status, 200);
    assert.match(r.text, KAZAKH_LETTERS, 'казахский текст');
    assert.match(r.text, /хабарлама/iu, 'термин «Хабарламалар» из глоссария §10');
    assert.ok(!r.text.includes('Отключить уведомления'));
  });

  it('частота /notify/*: 61-й запрос за 15 минут → 429', async (t) => {
    const e = await setup(t);
    for (let i = 1; i <= 60; i++) {
      const res = await e.ctx.get(`/notify/off?t=token${i}`);
      await res.arrayBuffer();
      assert.notEqual(res.status, 429, `запрос ${i}`);
    }
    const res = await e.ctx.get('/notify/off?t=token61');
    await res.arrayBuffer();
    assert.equal(res.status, 429);
  });
});
