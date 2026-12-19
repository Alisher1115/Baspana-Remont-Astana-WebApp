// Публичная страница «Политика конфиденциальности» /privacy: без входа, HTML с сервера (не SPA), два языка,
// оператор и почта только из настроек (с экранированием; почта из базы не публикуется), заголовки безопасности,
// и обещанные в ней сроки: события писем и файлы outbox удаляются через 14 дней.
// Контракт: docs/SPEC.md (v2) §2.1 (PRIVACY_OPERATOR, PRIVACY_CONTACT_EMAIL, OUTBOX_DIR), §5.4, §5.7, §8.2, §11, §13.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  start,
  PUBLIC_DIR,
  SERVER_DIR,
  assertSecurityHeaders,
  getSetCookies,
  devLogin,
  createObject,
  addEntry,
  fakeClock,
} from './helpers.js';

const INDEX = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
const KAZAKH_LETTERS = /[әғқңөұүһі]/u;
const { renderPrivacyPage } = await import(pathToFileURL(path.join(SERVER_DIR, 'privacy.js')).href);

async function page(ctx, p = '/privacy') {
  const res = await ctx.get(p);
  return { res, status: res.status, headers: res.headers, html: await res.text() };
}

/** Страница под CSP сайта (§5.4): без inline-скриптов и стилей, без обработчиков on*. */
function assertCspSafe(html, what) {
  assert.ok(!/<script\b/i.test(html), `${what}: нет <script> — страница работает без JS`);
  assert.ok(!/<style\b/i.test(html), `${what}: нет <style>`);
  assert.ok(!/\sstyle\s*=/i.test(html), `${what}: нет style="…"`);
  assert.ok(!/\son[a-z]+\s*=/i.test(html), `${what}: нет обработчиков on*=`);
}

describe('политика конфиденциальности /privacy (§5.7)', () => {
  let ctx;
  before(async () => {
    ctx = await start();
  });
  after(async () => {
    await ctx.close();
  });

  it('без входа → 200, полный HTML на русском (не index.html), заголовки безопасности, CSP, no-cache, без cookie', async () => {
    const { status, headers, html, res } = await page(ctx);
    assert.equal(status, 200);
    assert.match(headers.get('content-type') || '', /^text\/html; ?charset=utf-8$/i);
    assertSecurityHeaders(headers, '/privacy');
    assert.match(headers.get('cache-control') || '', /no-cache/);
    assert.equal(headers.get('content-language'), 'ru');
    assert.deepEqual(getSetCookies(res), [], 'страница не ставит cookie');
    assert.notEqual(html, INDEX, '/privacy не подменяется index.html (SPA)');
    assert.ok(!html.includes('/js/app.js'), 'без интерфейса SPA');
    assert.match(html, /^<!DOCTYPE html>/i);
    assert.match(html, /<html lang="ru">/);
    assert.match(html, /<title>Политика конфиденциальности — Baspana Remont Astana<\/title>/);
    assert.match(html, /<h1[^>]*>Политика конфиденциальности<\/h1>/);
    assert.ok(html.includes('Дата редакции: 19.12.2026'), 'дата редакции');
    assert.ok(html.includes('Оператор персональных данных — <strong>Baspana Remont Astana</strong>'), 'оператор по умолчанию');
    for (const fact of ['№ 94-V', 'статьи 12', 'Астан', 'Казахстан', 'Hoster.kz', 'согласия', 'статье 24', 'отозвать согласие', '14 дней', 'Отключить уведомления', 'Google']) {
      assert.ok(html.includes(fact), `в тексте есть «${fact}»`);
    }
    // Получатели — полный список, включая зарубежные (ст. 16); сроки — и для завершённых объектов, и для писем.
    for (const fact of ['компании Google', 'WhatsApp', 'Meta', 'статья 16', 'за пределы Казахстана', 'Сами по себе они не удаляются', 'служебных записей о письмах', 'сохраняются файлами на том же сервере', '«Завершён»']) {
      assert.ok(html.includes(fact), `в тексте есть «${fact}»`);
    }
    assert.ok(!html.includes('получает только ваше имя'), 'Google присылает больше — кабинет только использует имя, почту и идентификатор');
    assert.ok(html.includes('localhost:'), 'адрес сайта из PUBLIC_URL');
  });

  it('оформление кабинета: styles.css, логотип вверху, переключатель «Рус / Қаз» ссылками', async () => {
    const { html } = await page(ctx);
    assertCspSafe(html, '/privacy');
    assert.match(html, /<link rel="stylesheet" href="\/css\/styles\.css">/);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1/);
    const header = html.indexOf('<header');
    assert.ok(header !== -1 && header < html.indexOf('<h1'), 'шапка с логотипом — над заголовком');
    assert.match(html, /<img class="brand__mark" src="\/img\/mark-dark\.webp"/);
    assert.match(html, /<a class="lang-switch__btn" href="\/privacy" lang="ru" hreflang="ru" aria-current="page">Рус<\/a>/);
    assert.match(html, /<a class="lang-switch__btn" href="\/privacy\?lang=kk" lang="kk" hreflang="kk">Қаз<\/a>/);
    for (const m of html.matchAll(/\ssrc="([^"]*)"/g)) assert.match(m[1], /^\/img\//, `картинки — свои: ${m[1]}`);
  });

  it('?lang=kk → казахский текст и <html lang="kk">; другие значения lang → русский', async () => {
    const kk = await page(ctx, '/privacy?lang=kk');
    assert.equal(kk.status, 200);
    assertSecurityHeaders(kk.headers, '/privacy?lang=kk');
    assert.equal(kk.headers.get('content-language'), 'kk');
    assert.match(kk.html, /<html lang="kk">/);
    assert.match(kk.html, /<h1[^>]*>Құпиялылық саясаты<\/h1>/);
    assert.ok(kk.html.includes('Редакция күні: 19.12.2026'));
    assert.match(kk.html, KAZAKH_LETTERS);
    for (const term of ['Hoster.kz', '94-V', 'Нысан', 'Шығыс', 'Хабарламаларды өшіру']) {
      assert.ok(kk.html.toLowerCase().includes(term.toLowerCase()), `kk: «${term}»`);
    }
    for (const fact of ['Google компаниясы', 'WhatsApp', '16-бабы', '«Аяқталды»', 'аккаунтыңыз арқылы кіре аласыз', 'өздігінен жойылмайды']) {
      assert.ok(kk.html.includes(fact), `kk: «${fact}»`);
    }
    assert.ok(!kk.html.includes('Политика конфиденциальности'), 'kk: без русского заголовка');
    assert.match(kk.html, /href="\/privacy\?lang=kk" lang="kk" hreflang="kk" aria-current="page"/);
    assertCspSafe(kk.html, '/privacy?lang=kk');

    for (const p of ['/privacy?lang=en', '/privacy?lang=KK', '/privacy?lang=', '/privacy?x=1', '/privacy/']) {
      const r = await page(ctx, p);
      assert.equal(r.status, 200, p);
      assert.match(r.html, /<html lang="ru">/, p);
    }
  });

  it('HEAD → 200 без тела; другие методы → 405 с Allow: GET, HEAD', async () => {
    const head = await ctx.raw({ method: 'HEAD', path: '/privacy', headers: { Host: 'localhost' } });
    assert.equal(head.status, 200);
    assert.equal(head.buffer.length, 0);
    assert.match(head.headers['content-type'] || '', /^text\/html/);
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const r = await ctx.raw({ method, path: '/privacy', headers: { Host: 'localhost', 'Content-Length': '0' } });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.allow, 'GET, HEAD', method);
      assertSecurityHeaders(r.headers, `${method} /privacy`);
    }
  });

  it('не мешает SPA, /api, /auth, /notify: соседние пути — как раньше', async () => {
    for (const p of ['/privacyx', '/privacy/more', '/login', '/']) {
      const r = await page(ctx, p);
      assert.equal(r.status, 200, p);
      assert.equal(r.html, INDEX, `${p} → index.html (SPA)`);
    }
    const providers = await ctx.api('GET', '/api/auth/providers');
    assert.equal(providers.status, 200);
    assert.ok(Array.isArray(providers.body.providers));
    const unknownApi = await ctx.api('GET', '/api/privacy');
    assert.equal(unknownApi.status, 401, '/api/privacy — это API, а не страница');
    const notify = await page(ctx, '/notify/off');
    assert.equal(notify.status, 400, 'страница отписки без токена — как раньше');
    assert.match(notify.headers.get('cache-control') || '', /no-store/);
    const css = await ctx.get('/css/styles.css');
    assert.equal(css.status, 200);
    assert.ok((await css.text()).includes('.policy'), 'стили страницы — в общем styles.css');
  });
});

describe('/privacy: почта для обращений (§2.1, §5.7)', () => {
  let ctx;
  before(async () => {
    ctx = await start();
  });
  after(async () => {
    await ctx.close();
  });

  it('нет PRIVACY_CONTACT_EMAIL → строки с почтой нет, другой способ связи', async () => {
    const { html } = await page(ctx);
    assert.ok(!html.includes('mailto:'), 'нет ссылки mailto');
    assert.ok(!html.includes('Почта для вопросов'), 'нет строки с почтой');
    assert.ok(!/undefined|null/.test(html), 'нет «undefined»/«null» вместо почты');
    assert.ok(html.includes('свяжитесь с нами'), 'способ связи без почты');
    const kk = await page(ctx, '/privacy?lang=kk');
    assert.ok(!kk.html.includes('mailto:'));
  });

  it('почта из базы не публикуется: ни клиента, ни владельца (admin) — это адреса входа через Google', async () => {
    ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@example.com' });
    ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    for (const p of ['/privacy', '/privacy?lang=kk']) {
      const { html } = await page(ctx, p);
      assert.ok(!html.includes('aigerim@example.com'), `${p}: почта клиента не показывается`);
      assert.ok(!html.includes('owner@example.com'), `${p}: почта владельца не показывается без PRIVACY_CONTACT_EMAIL`);
      assert.ok(!html.includes('mailto:'), `${p}: без mailto`);
    }
    assert.ok((await page(ctx)).html.includes('свяжитесь с нами'), 'способ связи без почты');
  });
});

describe('/privacy: PRIVACY_OPERATOR и PRIVACY_CONTACT_EMAIL (§2.1)', () => {
  let ctx;
  before(async () => {
    ctx = await start({ privacyOperator: '  <b>"ТОО Баспана" & Co</b><script>alert(1)</script>  ', privacyContactEmail: ' info@baspana.kz ' });
    ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
  });
  after(async () => {
    await ctx.close();
  });

  it('оператор и почта из настроек подставляются и экранируются; почта владельца из базы не показывается', async () => {
    for (const p of ['/privacy', '/privacy?lang=kk']) {
      const { html } = await page(ctx, p);
      assert.ok(
        html.includes('<strong>&lt;b&gt;&quot;ТОО Баспана&quot; &amp; Co&lt;/b&gt;&lt;script&gt;alert(1)&lt;/script&gt;</strong>'),
        `${p}: оператор экранирован`,
      );
      assertCspSafe(html, p);
      assert.ok(!html.includes('<b>'), `${p}: разметка из настроек не попадает в страницу`);
      assert.ok(html.includes('href="mailto:info@baspana.kz">info@baspana.kz</a>'), `${p}: почта из PRIVACY_CONTACT_EMAIL`);
      assert.ok(!html.includes('owner@example.com'), `${p}: почта владельца не нужна, если почта задана`);
    }
  });

  it('почта не похожа на адрес → без mailto, текст экранирован', () => {
    const html = renderPrivacyPage({ lang: 'ru', email: '"><img src=x onerror=alert(1)>', site: 'example.kz' });
    assert.ok(!html.includes('mailto:'), 'без mailto');
    assert.ok(!/<img src=x/i.test(html), 'разметка из почты не попадает в страницу');
    assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'), 'текст почты экранирован');
    const site = renderPrivacyPage({ lang: 'kk', site: '<i>x</i>' });
    assert.ok(site.includes('&lt;i&gt;x&lt;/i&gt;') && !site.includes('<i>'), 'имя сайта экранировано');
    assert.ok(site.includes('<strong>Baspana Remont Astana</strong>'), 'пустой оператор → по умолчанию');
  });
});

describe('сроки из политики: события писем и файлы писем в outbox — 14 дней (§5.7, §8.2)', () => {
  it('при чистке удаляются отработанные события и свои файлы писем старше 14 дней; pending и чужие файлы остаются', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baspana-retention-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
    const clock = fakeClock();
    const outboxDir = path.join(dir, 'outbox');
    // Файловая БД: чистка идёт при запуске, поэтому «через N дней» — это перезапуск с переведёнными часами.
    const opts = { devLogin: true, now: clock.now, dbPath: path.join(dir, 'app.db'), uploadDir: path.join(dir, 'uploads'), outboxDir };
    const DAY = 24 * 60;
    const ownMail = () => fs.readdirSync(outboxDir).filter((n) => /^\d{8}-\d{6}-[0-9a-f]{12}\.eml$/.test(n));
    const restart = async (check) => {
      const ctx = await start(opts);
      try {
        return check(ctx);
      } finally {
        await ctx.close();
      }
    };

    let ctx = await start(opts);
    try {
      const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'azina@example.com' });
      const client = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@example.com' });
      const cookie = await devLogin(ctx, admin.id);
      const object = await createObject(ctx, cookie, { title: 'Квартира', address: 'Астана', clientId: client.id });
      const body = { kind: 'expense', amount: 12_345, date: '2026-12-18', description: 'Секретное описание' };
      const { entry } = await addEntry(ctx, cookie, object.id, body);
      clock.advance(11);
      assert.equal((await ctx.app.runNotifications()).sent, 1, 'письмо о новой записи — файлом в outbox');
      const del = await ctx.api('DELETE', `/api/entries/${entry.id}`, undefined, { cookie });
      assert.equal(del.status, 200);
      clock.advance(11);
      assert.equal((await ctx.app.runNotifications()).sent, 1, 'письмо об удалении записи');
      await addEntry(ctx, cookie, object.id, { ...body, description: 'Ждёт письма' }); // событие pending
      assert.equal(ownMail().length, 2, 'два письма в outbox');
    } finally {
      await ctx.close();
    }
    // Чужие файлы в папке писем не трогаем, даже старые; недописанный свой .eml.tmp — удаляем вместе с письмами.
    const old = new Date(clock.ms - 60 * DAY * 60_000);
    for (const name of ['notes.eml', 'keep.txt']) {
      fs.writeFileSync(path.join(outboxDir, name), 'x');
      fs.utimesSync(path.join(outboxDir, name), old, old);
    }
    fs.writeFileSync(path.join(outboxDir, '20261218-000000-0123456789ab.eml.tmp'), 'x');

    const statuses = (c) => c.db.prepare('SELECT status, payload FROM notification_events ORDER BY id').all();

    clock.advance(13 * DAY);
    await restart((c) => {
      assert.deepEqual(statuses(c).map((e) => e.status), ['sent', 'sent', 'pending'], 'через 13 дней события на месте');
      assert.equal(ownMail().length, 2, 'через 13 дней письма на месте');
    });

    clock.advance(DAY);
    await restart((c) => {
      const left = statuses(c);
      assert.deepEqual(left.map((e) => e.status), ['pending'], 'через 14 дней остаётся только pending');
      assert.ok(!left.some((e) => e.payload.includes('Секретное описание')), 'содержимого удалённой записи больше нет');
      assert.equal(ownMail().length, 0, 'письма старше 14 дней удалены');
      assert.deepEqual(fs.readdirSync(outboxDir).sort(), ['keep.txt', 'notes.eml'], 'чужие файлы остались, .eml.tmp удалён');
    });
  });
});
