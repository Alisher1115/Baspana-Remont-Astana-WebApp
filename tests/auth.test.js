// Сессии, dev-вход, список провайдеров, профиль (PATCH /api/auth/me), 401, выход, CSRF, тело запроса.
// Контракт: docs/SPEC.md §5.4, §5.6, §6 «Вход и профиль», §11.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  start,
  devLogin,
  findCookie,
  isClearingCookie,
  sha256hex,
  assertError,
  assertValidation,
} from './helpers.js';

const HTTPS_URL = 'https://cabinet.example.kz';

const GOOGLE = { clientId: 'g-id.apps.googleusercontent.com', clientSecret: 'g-secret' };

describe('GET /api/auth/providers', () => {
  it('без провайдеров — пустой список и devLogin=false', async (t) => {
    const ctx = await start();
    t.after(ctx.close);
    const r = await ctx.api('GET', '/api/auth/providers');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.providers, []);
    assert.equal(r.body.devLogin, false);
  });

  it('Google настроен — в списке только google, с названием', async (t) => {
    const ctx = await start({ publicUrl: HTTPS_URL, providers: { google: GOOGLE } });
    t.after(ctx.close);
    const r = await ctx.api('GET', '/api/auth/providers');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.providers, [{ id: 'google', name: 'Google' }]);
    assert.equal(r.body.devLogin, false);
  });

  it('Apple убран: его настройки игнорируются, в списке только google', async (t) => {
    const ctx = await start({
      publicUrl: HTTPS_URL,
      providers: {
        // порядок ключей намеренно такой: прежний apple первым
        apple: { clientId: 'kz.baspana.web', teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: 'pem' },
        google: GOOGLE,
      },
    });
    t.after(ctx.close);
    const r = await ctx.api('GET', '/api/auth/providers');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.providers, [{ id: 'google', name: 'Google' }]);
  });

  it('только Apple в настройках — список пуст', async (t) => {
    const ctx = await start({
      publicUrl: HTTPS_URL,
      providers: { apple: { clientId: 'kz.baspana.web', teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: 'pem' } },
    });
    t.after(ctx.close);
    const r = await ctx.api('GET', '/api/auth/providers');
    assert.deepEqual(r.body.providers, []);
  });

  it('Instagram больше не поддерживается: его настройки игнорируются', async (t) => {
    const ctx = await start({
      providers: { instagram: { clientId: 'ig-id', clientSecret: 'ig-secret' }, google: GOOGLE },
    });
    t.after(ctx.close);
    const r = await ctx.api('GET', '/api/auth/providers');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.providers.map((p) => p.id), ['google']);
    const s = await ctx.get('/auth/instagram/start');
    assert.ok([302, 303].includes(s.status), `ожидался редирект, получен ${s.status}`);
    const u = new URL(s.headers.get('location'), ctx.base);
    assert.equal(u.pathname, '/login');
    assert.equal(u.searchParams.get('error'), 'failed');
  });

  it('Google с неполными настройками не включается', async (t) => {
    for (const google of [{ clientId: 'only-id' }, { clientSecret: 'only-secret' }, { clientId: ' ', clientSecret: 'x' }]) {
      const ctx = await start({ publicUrl: HTTPS_URL, providers: { google } });
      t.after(ctx.close);
      const r = await ctx.api('GET', '/api/auth/providers');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.providers, [], JSON.stringify(google));
    }
  });

  it('devLogin=true при включённом dev-входе и Host localhost', async (t) => {
    const ctx = await start({ devLogin: true });
    t.after(ctx.close);
    const r = await ctx.api('GET', '/api/auth/providers');
    assert.equal(r.status, 200);
    assert.equal(r.body.devLogin, true);
  });

  it('доступен без входа и без X-Requested-With', async (t) => {
    const ctx = await start();
    t.after(ctx.close);
    const r = await ctx.api('GET', '/api/auth/providers', undefined, { headers: { 'X-Requested-With': null } });
    assert.equal(r.status, 200);
  });
});

describe('createApp: createUser', () => {
  it('createUser возвращает User с lang и notify по умолчанию', async (t) => {
    const ctx = await start();
    t.after(ctx.close);
    const u = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@example.com' });
    assert.equal(typeof u.id, 'number');
    assert.equal(u.name, 'Айгерим');
    assert.equal(u.email, 'aigerim@example.com');
    assert.equal(u.role, 'client');
    assert.equal(u.lang, 'ru');
    assert.equal(u.notify, true);
    const k = ctx.app.createUser({ role: 'client', name: 'Ерлан', lang: 'kk', notify: false });
    assert.equal(k.email, null);
    assert.equal(k.lang, 'kk');
    assert.equal(k.notify, false);
  });
});

describe('createApp: adminEmail / adminName (§5.5)', () => {
  const admins = (ctx) => ctx.db.prepare("SELECT id, name, email FROM users WHERE role = 'admin'").all();

  it('admin ещё нет → создаётся при старте', async (t) => {
    const ctx = await start({ adminEmail: 'azina@example.com', adminName: 'Азина' });
    t.after(ctx.close);
    const list = admins(ctx);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'Азина');
    assert.equal(String(list[0].email).toLowerCase(), 'azina@example.com');
  });

  it('без adminEmail admin не создаётся', async (t) => {
    const ctx = await start();
    t.after(ctx.close);
    assert.equal(admins(ctx).length, 0);
  });
});

describe('dev-вход (§5.6)', () => {
  it('dev-users и dev-login работают при devLogin + Host localhost', async (t) => {
    const ctx = await start({ devLogin: true });
    t.after(ctx.close);
    const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    const client = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@example.com' });

    const list = await ctx.api('GET', '/api/auth/dev-users');
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body.users));
    const byId = new Map(list.body.users.map((u) => [u.id, u]));
    assert.deepEqual([...byId.keys()].sort((a, b) => a - b), [admin.id, client.id].sort((a, b) => a - b));
    assert.equal(byId.get(admin.id).name, 'Азина');
    assert.equal(byId.get(admin.id).role, 'admin');
    assert.equal(byId.get(client.id).role, 'client');

    const r = await ctx.api('POST', '/api/auth/dev-login', { userId: client.id });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.user, {
      id: client.id,
      name: 'Айгерим',
      email: 'aigerim@example.com',
      role: 'client',
      lang: 'ru',
      notify: true,
      notifyEmail: 'aigerim@example.com',
      hasGoogle: false,
    });

    const sid = findCookie(r.res, 'sid');
    assert.ok(sid && sid.value, 'cookie sid');
    assert.equal(sid.attrs.httponly, true, 'HttpOnly');
    assert.equal(String(sid.attrs.samesite).toLowerCase(), 'lax', 'SameSite=Lax');
    assert.equal(sid.attrs.path, '/', 'Path=/');
    assert.equal(sid.attrs['max-age'], '15552000', 'клиент: Max-Age=15552000 (180 дней)');
    assert.equal(sid.attrs.secure, undefined, 'без Secure при http PUBLIC_URL');
    assert.match(sid.value, /^[A-Za-z0-9_-]{43}$/, '32 байта base64url');

    const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie: `sid=${sid.value}` });
    assert.equal(me.status, 200);
    assert.deepEqual(me.body.user, r.body.user);

    // в БД только sha256 токена
    const rows = ctx.db.prepare('SELECT token_hash, user_id FROM sessions').all();
    assert.ok(rows.some((s) => s.token_hash === sha256hex(sid.value) && s.user_id === client.id), 'sha256 в sessions');
    assert.ok(!rows.some((s) => s.token_hash === sid.value), 'сырой токен не хранится');
  });

  it('cookie sid получает Secure при https PUBLIC_URL', async (t) => {
    const ctx = await start({ devLogin: true, publicUrl: HTTPS_URL });
    t.after(ctx.close);
    const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    const r = await ctx.api('POST', '/api/auth/dev-login', { userId: admin.id });
    assert.equal(r.status, 200);
    const sid = findCookie(r.res, 'sid');
    assert.equal(sid.attrs.secure, true);
  });

  it('Host 127.0.0.1:<port> и [::1]:<port> тоже считаются локальными', async (t) => {
    const ctx = await start({ devLogin: true });
    t.after(ctx.close);
    ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    for (const host of [`127.0.0.1:${ctx.port}`, `[::1]:${ctx.port}`, 'localhost']) {
      const r = await ctx.raw({ path: '/api/auth/dev-users', headers: { Host: host } });
      assert.equal(r.status, 200, `Host ${host}`);
    }
  });

  it('404, если devLogin выключен', async (t) => {
    const ctx = await start({ devLogin: false });
    t.after(ctx.close);
    const u = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    const a = await ctx.api('GET', '/api/auth/dev-users');
    assertError(a, 404, 'not_found');
    const b = await ctx.api('POST', '/api/auth/dev-login', { userId: u.id });
    assertError(b, 404, 'not_found');
    assert.equal(findCookie(b.res, 'sid'), undefined);
  });

  it('404 при чужом Host (example.com, localhost.evil.com)', async (t) => {
    const ctx = await start({ devLogin: true });
    t.after(ctx.close);
    const u = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    for (const host of ['example.com', `example.com:${ctx.port}`, 'localhost.evil.com']) {
      const a = await ctx.raw({ path: '/api/auth/dev-users', headers: { Host: host } });
      assert.equal(a.status, 404, `dev-users, Host ${host}`);
      const body = JSON.stringify({ userId: u.id });
      const b = await ctx.raw({
        method: 'POST',
        path: '/api/auth/dev-login',
        headers: {
          Host: host,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        body,
      });
      assert.equal(b.status, 404, `dev-login, Host ${host}`);
      assert.equal(findCookie(b, 'sid'), undefined, `без cookie, Host ${host}`);
    }
  });

  it('404 при NODE_ENV=production', async (t) => {
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    t.after(() => {
      if (saved === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = saved;
    });
    // NODE_ENV выставлен и до createApp, и во время запросов — подходит для любой реализации проверки
    const ctx = await start({ devLogin: true });
    t.after(ctx.close);
    const u = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    const a = await ctx.api('GET', '/api/auth/dev-users');
    assert.equal(a.status, 404);
    const b = await ctx.api('POST', '/api/auth/dev-login', { userId: u.id });
    assert.equal(b.status, 404);
    assert.equal(findCookie(b.res, 'sid'), undefined);
  });

  it('404 для запроса через прокси (X-Forwarded-For / X-Real-IP / Forwarded), даже с Host localhost', async (t) => {
    const ctx = await start({ devLogin: true });
    t.after(ctx.close);
    const u = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    const proxied = [
      { 'X-Forwarded-For': '203.0.113.9' },
      { 'X-Real-IP': '203.0.113.9' },
      { Forwarded: 'for=203.0.113.9' },
      { 'X-Forwarded-Host': 'localhost' },
    ];
    for (const extra of proxied) {
      const what = Object.keys(extra)[0];
      const a = await ctx.raw({ path: '/api/auth/dev-users', headers: { Host: 'localhost', ...extra } });
      assert.equal(a.status, 404, `dev-users, ${what}`);
      assert.ok(!a.text.includes('Азина'), `список пользователей не выдан, ${what}`);
      const body = JSON.stringify({ userId: u.id });
      const b = await ctx.raw({
        method: 'POST',
        path: '/api/auth/dev-login',
        headers: {
          Host: 'localhost',
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...extra,
        },
        body,
      });
      assert.equal(b.status, 404, `dev-login, ${what}`);
      assert.equal(findCookie(b, 'sid'), undefined, `без cookie, ${what}`);
      const p = await ctx.raw({ path: '/api/auth/providers', headers: { Host: 'localhost', ...extra } });
      assert.equal(p.body.devLogin, false, `providers.devLogin, ${what}`);
    }
    // без заголовков прокси — работает
    const ok = await ctx.raw({ path: '/api/auth/dev-users', headers: { Host: 'localhost' } });
    assert.equal(ok.status, 200);
  });

  it('dev-вход только с петлевого адреса сокета; DEV_LOGIN отключается при не-localhost PUBLIC_URL', async () => {
    const { devLoginAllowed, isLoopbackAddress, isLocalPublicUrl } = await import('../server/auth/dev.js');
    const req = (remoteAddress, headers = {}) => ({ headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress } });
    for (const addr of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) {
      assert.equal(isLoopbackAddress(addr), true, addr);
      assert.equal(devLoginAllowed(true, req(addr)), true, `сокет ${addr}`);
    }
    for (const addr of ['203.0.113.9', '::ffff:203.0.113.9', '10.0.0.5', '0.0.0.0', '', undefined]) {
      assert.equal(isLoopbackAddress(addr), false, String(addr));
      assert.equal(devLoginAllowed(true, req(addr)), false, `сокет ${addr} (Host localhost подделан)`);
    }
    assert.equal(devLoginAllowed(false, req('127.0.0.1')), false, 'выключен флагом');
    assert.equal(devLoginAllowed(true, req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), false, 'через прокси');

    for (const url of ['http://localhost:3000', 'http://127.0.0.1:8080', 'http://[::1]:3000', 'http://LOCALHOST']) {
      assert.equal(isLocalPublicUrl(url), true, url);
    }
    for (const url of ['https://localhost:3000', 'https://cabinet.example.kz', 'http://cabinet.example.kz', 'http://203.0.113.9:3000', 'не адрес']) {
      assert.equal(isLocalPublicUrl(url), false, url);
    }
  });

  it('dev-login несуществующего пользователя не создаёт сессию', async (t) => {
    const ctx = await start({ devLogin: true });
    t.after(ctx.close);
    const r = await ctx.api('POST', '/api/auth/dev-login', { userId: 9999 });
    assert.ok(r.status >= 400 && r.status < 500, `ожидалась ошибка 4xx, получен ${r.status}`);
    assert.equal(typeof r.body?.code, 'string', 'ошибка с code');
    assert.equal(findCookie(r.res, 'sid')?.value || '', '');
  });
});

describe('PATCH /api/auth/me (§6)', () => {
  let ctx;
  let admin;
  let client;
  let adminCookie;
  let clientCookie;
  before(async () => {
    ctx = await start({ devLogin: true });
    admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    client = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@example.com' });
    adminCookie = await devLogin(ctx, admin.id);
    clientCookie = await devLogin(ctx, client.id);
  });
  after(async () => {
    await ctx.close();
  });

  const dbUser = (id) => ctx.db.prepare('SELECT lang, notify, role, name FROM users WHERE id = ?').get(id);

  it('клиент меняет язык: {user} с lang=kk, сохраняется в БД', async () => {
    const r = await ctx.api('PATCH', '/api/auth/me', { lang: 'kk' }, { cookie: clientCookie });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.user.id, client.id);
    assert.equal(r.body.user.lang, 'kk');
    assert.equal(r.body.user.notify, true);
    assert.equal(dbUser(client.id).lang, 'kk');
    const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie: clientCookie });
    assert.equal(me.body.user.lang, 'kk');
    const back = await ctx.api('PATCH', '/api/auth/me', { lang: 'ru' }, { cookie: clientCookie });
    assert.equal(back.status, 200);
    assert.equal(back.body.user.lang, 'ru');
  });

  it('неизвестный язык → 400 lang_invalid, ничего не меняется', async () => {
    for (const lang of ['en', '', 'russian', 1]) {
      const r = await ctx.api('PATCH', '/api/auth/me', { lang }, { cookie: clientCookie });
      assertValidation(r, 'lang');
    }
    assert.equal(dbUser(client.id).lang, 'ru');
  });

  it('клиент выключает и включает письма (notify)', async () => {
    let r = await ctx.api('PATCH', '/api/auth/me', { notify: false }, { cookie: clientCookie });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.user.notify, false);
    assert.equal(dbUser(client.id).notify, 0);
    r = await ctx.api('PATCH', '/api/auth/me', { lang: 'kk', notify: true }, { cookie: clientCookie });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.user.notify, true);
    assert.equal(r.body.user.lang, 'kk');
    assert.equal(dbUser(client.id).notify, 1);
    await ctx.api('PATCH', '/api/auth/me', { lang: 'ru' }, { cookie: clientCookie });
  });

  it('notifyEmail: клиент без почты получает письма на почту входа — /api/auth/me показывает её (Настройки)', async () => {
    const bob = ctx.app.createUser({ role: 'client', name: 'Бекзат', phone: '+7 701 123 45 67' });
    const bobCookie = await devLogin(ctx, bob.id);
    let me = await ctx.api('GET', '/api/auth/me', undefined, { cookie: bobCookie });
    assert.equal(me.body.user.email, null);
    assert.equal(me.body.user.notifyEmail, null, 'адреса нет — «Почта не указана»');

    // клиент вошёл через Google: письма уходят на эту почту (§8.2), и /api/auth/me это показывает
    const now = new Date().toISOString();
    ctx.db
      .prepare('INSERT INTO identities (user_id, provider, subject, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(bob.id, 'google', 'g-bob', 'bob@gmail.com', now, now);
    me = await ctx.api('GET', '/api/auth/me', undefined, { cookie: bobCookie });
    assert.equal(me.body.user.email, null);
    assert.equal(me.body.user.notifyEmail, 'bob@gmail.com');
    const p = await ctx.api('PATCH', '/api/auth/me', { notify: false }, { cookie: bobCookie });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.body.user.notifyEmail, 'bob@gmail.com', 'PATCH тоже возвращает notifyEmail');
    const list = await ctx.api('GET', '/api/clients', undefined, { cookie: adminCookie });
    assert.equal(list.body.clients.find((c) => c.id === bob.id).notifyEmail, 'bob@gmail.com', 'как Client.notifyEmail у владельца');

    const adm = await ctx.api('GET', '/api/auth/me', undefined, { cookie: adminCookie });
    assert.equal('notifyEmail' in adm.body.user, false, 'у admin писем о записях нет');
  });

  it('notify не boolean → 400 notify_invalid', async () => {
    for (const notify of ['yes', 'false', 1]) {
      const r = await ctx.api('PATCH', '/api/auth/me', { notify }, { cookie: clientCookie });
      assertValidation(r, 'notify');
    }
    assert.equal(dbUser(client.id).notify, 1);
  });

  it('admin: notify игнорируется, lang меняется', async () => {
    const r = await ctx.api('PATCH', '/api/auth/me', { notify: false, lang: 'kk' }, { cookie: adminCookie });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.user.role, 'admin');
    assert.equal(r.body.user.lang, 'kk');
    assert.equal(r.body.user.notify, true, 'notify у admin не меняется');
    assert.equal(dbUser(admin.id).notify, 1);
    await ctx.api('PATCH', '/api/auth/me', { lang: 'ru' }, { cookie: adminCookie });
  });

  it('пустое тело — 200 без изменений; посторонние поля (role, name, email) игнорируются', async () => {
    const r0 = await ctx.api('PATCH', '/api/auth/me', {}, { cookie: clientCookie });
    assert.equal(r0.status, 200, r0.text);
    assert.equal(r0.body.user.id, client.id);
    const r = await ctx.api(
      'PATCH',
      '/api/auth/me',
      { role: 'admin', name: 'Взлом', email: 'hacker@example.com', lang: 'ru' },
      { cookie: clientCookie },
    );
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.user.role, 'client');
    assert.equal(r.body.user.name, 'Айгерим');
    assert.equal(r.body.user.email, 'aigerim@example.com');
    const row = dbUser(client.id);
    assert.equal(row.role, 'client');
    assert.equal(row.name, 'Айгерим');
  });

  it('без X-Requested-With → 403 csrf; без входа → 401', async () => {
    const r = await ctx.api('PATCH', '/api/auth/me', { lang: 'kk' }, { cookie: clientCookie, headers: { 'X-Requested-With': null } });
    assertError(r, 403, 'csrf');
    assert.equal(dbUser(client.id).lang, 'ru');
    const anon = await ctx.api('PATCH', '/api/auth/me', { lang: 'kk' });
    assertError(anon, 401, 'unauthorized');
  });
});

describe('сессии: 401 и выход', () => {
  let ctx;
  let admin;
  before(async () => {
    ctx = await start({ devLogin: true });
    admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
  });
  after(async () => {
    await ctx.close();
  });

  const PROTECTED = [
    ['GET', '/api/auth/me'],
    ['PATCH', '/api/auth/me', { lang: 'kk' }],
    ['POST', '/api/auth/logout'],
    ['GET', '/api/objects'],
    ['POST', '/api/objects', { title: 'Квартира' }],
    ['GET', '/api/objects/1'],
    ['PATCH', '/api/objects/1', { title: 'Квартира' }],
    ['DELETE', '/api/objects/1'],
    ['GET', '/api/objects/1/report.pdf'],
    ['POST', '/api/objects/1/entries', { kind: 'income', amount: 1, date: '2026-12-18', description: 'x' }],
    ['PATCH', '/api/entries/1', { amount: 5 }],
    ['DELETE', '/api/entries/1'],
    ['POST', '/api/entries/1/attachments'],
    ['GET', '/api/attachments/1'],
    ['DELETE', '/api/attachments/1'],
    ['GET', '/api/clients'],
    ['POST', '/api/clients', { name: 'Клиент' }],
    ['PATCH', '/api/clients/1', { name: 'Клиент' }],
    ['DELETE', '/api/clients/1'],
    ['POST', '/api/clients/1/invite'],
    ['DELETE', '/api/clients/1/sessions'],
    ['DELETE', '/api/clients/1/identities/1'],
  ];

  for (const [method, p, body] of PROTECTED) {
    it(`${method} ${p} без сессии → 401 unauthorized`, async () => {
      const r = await ctx.api(method, p, body);
      assertError(r, 401, 'unauthorized');
    });
  }

  it('неизвестный токен sid → 401', async () => {
    const r = await ctx.api('GET', '/api/auth/me', undefined, { cookie: `sid=${'A'.repeat(43)}` });
    assertError(r, 401, 'unauthorized');
  });

  it('просроченная сессия → 401', async () => {
    const cookie = await devLogin(ctx, admin.id);
    const token = cookie.slice('sid='.length);
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie })).status, 200);
    ctx.db
      .prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
      .run('2001-01-01T00:00:00.000Z', sha256hex(token));
    const r = await ctx.api('GET', '/api/auth/me', undefined, { cookie });
    assertError(r, 401, 'unauthorized');
  });

  it('logout: 204, сессия удалена, cookie очищена; другая сессия жива', async () => {
    const cookie = await devLogin(ctx, admin.id);
    const other = await devLogin(ctx, admin.id);
    const token = cookie.slice('sid='.length);

    const r = await ctx.api('POST', '/api/auth/logout', undefined, { cookie });
    assert.equal(r.status, 204);
    const cleared = findCookie(r.res, 'sid');
    assert.ok(cleared, 'Set-Cookie sid в ответе');
    assert.ok(isClearingCookie(cleared), `cookie sid очищена (Max-Age=0): ${cleared.line}`);

    const row = ctx.db.prepare('SELECT 1 AS x FROM sessions WHERE token_hash = ?').get(sha256hex(token));
    assert.equal(row, undefined, 'строка сессии удалена');

    const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(me.status, 401);

    const me2 = await ctx.api('GET', '/api/auth/me', undefined, { cookie: other });
    assert.equal(me2.status, 200, 'другая сессия того же пользователя не затронута');
  });
});

describe('CSRF (§5.4)', () => {
  let ctx;
  let cookie;
  before(async () => {
    ctx = await start({ devLogin: true });
    const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    cookie = await devLogin(ctx, admin.id);
  });
  after(async () => {
    await ctx.close();
  });

  const countObjects = () => ctx.db.prepare('SELECT COUNT(*) AS n FROM objects').get().n;

  it('POST без X-Requested-With → 403 csrf, ничего не создано', async () => {
    const n = countObjects();
    const r = await ctx.api('POST', '/api/objects', { title: 'Квартира' }, { cookie, headers: { 'X-Requested-With': null } });
    assertError(r, 403, 'csrf');
    assert.equal(countObjects(), n);
  });

  it('X-Requested-With с другим значением → 403 csrf', async () => {
    const r = await ctx.api('POST', '/api/objects', { title: 'Квартира' }, {
      cookie,
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    assertError(r, 403, 'csrf');
  });

  it('PATCH и DELETE без X-Requested-With → 403', async () => {
    const created = await ctx.api('POST', '/api/objects', { title: 'Дом' }, { cookie });
    assert.equal(created.status, 201);
    const id = created.body.object.id;
    const p = await ctx.api('PATCH', `/api/objects/${id}`, { title: 'Взлом' }, { cookie, headers: { 'X-Requested-With': null } });
    assertError(p, 403, 'csrf');
    const d = await ctx.api('DELETE', `/api/objects/${id}`, undefined, { cookie, headers: { 'X-Requested-With': null } });
    assertError(d, 403, 'csrf');
    const g = await ctx.api('GET', `/api/objects/${id}`, undefined, { cookie });
    assert.equal(g.status, 200);
    assert.equal(g.body.object.title, 'Дом');
  });

  it('logout без X-Requested-With → 403, сессия жива', async () => {
    const r = await ctx.api('POST', '/api/auth/logout', undefined, { cookie, headers: { 'X-Requested-With': null } });
    assertError(r, 403, 'csrf');
    const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(me.status, 200);
  });

  it('чужой Origin → 403 csrf', async () => {
    for (const origin of ['http://evil.example', 'https://evil.example', 'http://localhost:1']) {
      const r = await ctx.api('POST', '/api/objects', { title: 'Квартира' }, { cookie, headers: { Origin: origin } });
      assertError(r, 403, 'csrf');
    }
  });

  it('совпадающий Origin → запрос проходит', async () => {
    const r = await ctx.api('POST', '/api/objects', { title: 'Квартира' }, { cookie, headers: { Origin: ctx.base } });
    assert.equal(r.status, 201);
  });

  it('GET не требует X-Requested-With', async () => {
    const r = await ctx.api('GET', '/api/objects', undefined, { cookie, headers: { 'X-Requested-With': null } });
    assert.equal(r.status, 200);
  });
});

describe('тело запроса к API', () => {
  let ctx;
  let cookie;
  before(async () => {
    ctx = await start({ devLogin: true });
    const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
    cookie = await devLogin(ctx, admin.id);
  });
  after(async () => {
    await ctx.close();
  });

  it('некорректный JSON → 400 bad_json', async () => {
    for (const rawBody of ['{bad json', '{"title": "Квартира",}', "{'title':'x'}"]) {
      const r = await ctx.api('POST', '/api/objects', undefined, { cookie, rawBody });
      assertError(r, 400, 'bad_json');
    }
  });

  it('тело больше 64 КБ → 413 too_large', async () => {
    const big = JSON.stringify({ title: 'Квартира', address: 'а'.repeat(40000) }); // ~80 КБ в UTF-8
    assert.ok(Buffer.byteLength(big) > 65536);
    const r = await ctx.api('POST', '/api/objects', undefined, { cookie, rawBody: big });
    assertError(r, 413, 'too_large');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM objects').get().n, 0);
  });

  it('тело чуть меньше 64 КБ не отклоняется как слишком большое', async () => {
    const body = JSON.stringify({ title: 'Квартира', address: 'a'.repeat(60000) });
    const r = await ctx.api('POST', '/api/objects', undefined, { cookie, rawBody: body });
    assertValidation(r, 'address');
  });
});
