// Вход через Google против мок-провайдера (Apple и Instagram убраны); приглашения; ограничение частоты.
// Контракт: docs/SPEC.md (v2) §5.1–§5.4, §6 «Вход и профиль». Настоящие адреса провайдеров не вызываются.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  start,
  startMockProvider,
  makeIdToken,
  nowSec,
  oauthStart,
  oauthCallback,
  sidFrom,
  findCookie,
  isClearingCookie,
  locationOf,
  assertLoginError,
  assertError,
  devLogin,
  sha256hex,
} from './helpers.js';

const G_ID = 'g-client-123.apps.googleusercontent.com';
const G_SECRET = 'g-secret-xyz';

let mock;
before(async () => {
  mock = await startMockProvider();
});
after(async () => {
  await mock.close();
});

const googleCfg = () => {
  const { authorizeUrl, tokenUrl } = mock.urls('google');
  return { clientId: G_ID, clientSecret: G_SECRET, authorizeUrl, tokenUrl };
};

/** Новое приложение на каждый тест: ограничение частоты /auth/* живёт в экземпляре. */
async function env(t, options = {}) {
  mock.reset();
  const ctx = await start({ providers: { google: googleCfg() }, ...options });
  t.after(ctx.close);
  return ctx;
}

const googleClaims = (nonce, over = {}) => ({
  iss: 'https://accounts.google.com',
  azp: G_ID,
  aud: G_ID,
  sub: 'g-sub-1',
  email: 'aigerim@gmail.com',
  email_verified: true,
  name: 'Aigerim N',
  nonce,
  iat: nowSec(),
  exp: nowSec() + 3600,
  ...over,
});

/** Полный вход через Google: start → мок token → callback. */
async function googleLogin(ctx, { query = {}, claims = {}, token } = {}) {
  const s = await oauthStart(ctx, 'google', query);
  assert.equal(s.status, 302, `start: ${s.status}`);
  assert.ok(s.state, 'state в Location');
  assert.ok(s.cookie, 'cookie oflow');
  mock.on(
    '/google/token',
    token ??
      (() => ({
        json: {
          access_token: 'ya29.test',
          token_type: 'Bearer',
          expires_in: 3599,
          scope: 'openid email profile',
          id_token: makeIdToken(googleClaims(s.nonce, claims)),
        },
      })),
  );
  const res = await oauthCallback(ctx, 'google', { code: 'code-123', state: s.state, scope: 'openid email profile' }, s.cookie);
  return { s, res, sid: sidFrom(res) };
}

/** Проверяет успешный вход: 302 на next, cookie sid, /api/auth/me = userId. */
async function assertLoggedIn(ctx, res, userId, next = '/') {
  assert.equal(res.status, 302, `ожидался 302, получен ${res.status} → ${res.headers.get('location')}`);
  const u = locationOf(res, ctx.base);
  assert.equal(u.searchParams.get('error'), null, `ошибка входа: ${u.href}`);
  assert.equal(u.pathname + u.search, next);
  const sid = sidFrom(res);
  assert.ok(sid, 'cookie sid');
  const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie: sid });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, userId);
  return sid;
}

const identityOf = (ctx, provider, subject) =>
  ctx.db.prepare('SELECT * FROM identities WHERE provider = ? AND subject = ?').get(provider, subject);
const flowsCount = (ctx) => ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_flows').get().n;
const sessionsCount = (ctx) => ctx.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;

// ---------------------------------------------------------------------------
describe('Google', () => {
  it('start: 302 на authorize с client_id, redirect_uri, state, nonce, PKCE S256, scope; cookie oflow', async (t) => {
    const ctx = await env(t);
    const s = await oauthStart(ctx, 'google');
    assert.equal(s.status, 302);
    const { authorizeUrl } = googleCfg();
    assert.equal(s.authUrl.origin + s.authUrl.pathname, authorizeUrl);
    const q = s.authUrl.searchParams;
    assert.equal(q.get('client_id'), G_ID);
    assert.equal(q.get('redirect_uri'), 'http://localhost:3000/auth/google/callback', 'PUBLIC_URL по умолчанию');
    assert.equal(q.get('response_type'), 'code');
    assert.equal(q.get('scope'), 'openid email profile');
    assert.match(q.get('state'), /^[A-Za-z0-9_-]{43}$/, 'state — 32 байта base64url');
    assert.ok(q.get('nonce') && q.get('nonce').length >= 16, 'nonce');
    assert.match(q.get('code_challenge') || '', /^[A-Za-z0-9_-]{43}$/, 'code_challenge');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.equal(q.get('prompt'), 'select_account');

    assert.equal(s.oflow.value, s.state, 'oflow=<state>');
    assert.equal(s.oflow.attrs.httponly, true);
    assert.equal(s.oflow.attrs.path, '/auth');
    assert.equal(s.oflow.attrs['max-age'], '600');
    assert.equal(String(s.oflow.attrs.samesite).toLowerCase(), 'lax', 'SameSite=Lax при http');
    assert.equal(s.oflow.attrs.secure, undefined);
    assert.match(s.res.headers.get('cache-control') || '', /no-store/);

    const row = ctx.db.prepare('SELECT * FROM oauth_flows WHERE state_hash = ?').get(sha256hex(s.state));
    assert.ok(row, 'в oauth_flows хранится sha256(state)');
    assert.equal(row.provider, 'google');
    assert.equal(row.nonce, q.get('nonce'));
    assert.equal(row.next_path, '/');
    assert.ok(Date.parse(row.expires_at) > Date.now() + 9 * 60_000 && Date.parse(row.expires_at) <= Date.now() + 10 * 60_000 + 5000);
  });

  it('https PUBLIC_URL: redirect_uri из publicUrl, oflow SameSite=Lax; Secure; вход GET-редиректом проходит', async (t) => {
    const ctx = await env(t, { publicUrl: 'https://cabinet.example.kz' });
    const user = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const { s, res } = await googleLogin(ctx);
    assert.equal(s.authUrl.searchParams.get('redirect_uri'), 'https://cabinet.example.kz/auth/google/callback');
    // Google возвращает пользователя переходом верхнего уровня (GET): Lax-cookie в нём отправляется, None не нужен.
    assert.equal(String(s.oflow.attrs.samesite).toLowerCase(), 'lax', 'SameSite=Lax и при https');
    assert.equal(s.oflow.attrs.secure, true, 'Secure при https');

    await assertLoggedIn(ctx, res, user.id);
    const sid = findCookie(res, 'sid');
    assert.equal(sid.attrs.secure, true, 'sid Secure при https');
    assert.equal(String(sid.attrs.samesite).toLowerCase(), 'lax');
    const oflow = findCookie(res, 'oflow');
    assert.ok(oflow && isClearingCookie(oflow), 'cookie oflow очищена');
    assert.equal(String(oflow.attrs.samesite).toLowerCase(), 'lax', 'очистка — с теми же атрибутами');
    assert.equal(oflow.attrs.secure, true);
    const tr = mock.requests.find((r) => r.path === '/google/token');
    assert.equal(tr.form.get('redirect_uri'), 'https://cabinet.example.kz/auth/google/callback', 'тот же redirect_uri при обмене code');
  });

  it('вход по подтверждённой почте существующего пользователя: 302 на /, sid, личность создана', async (t) => {
    const ctx = await env(t);
    const user = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const { s, res } = await googleLogin(ctx, { claims: { email: 'Aigerim@Gmail.com' } });
    await assertLoggedIn(ctx, res, user.id, '/');

    const sid = findCookie(res, 'sid');
    assert.equal(sid.attrs.httponly, true);
    assert.equal(String(sid.attrs.samesite).toLowerCase(), 'lax');
    assert.equal(sid.attrs.path, '/');
    assert.equal(sid.attrs['max-age'], '15552000', 'клиент: 180 дней');
    const oflow = findCookie(res, 'oflow');
    assert.ok(oflow && isClearingCookie(oflow), 'cookie oflow очищена');
    assert.match(res.headers.get('cache-control') || '', /no-store/);

    const idn = identityOf(ctx, 'google', 'g-sub-1');
    assert.ok(idn, 'личность создана');
    assert.equal(idn.user_id, user.id);
    assert.equal(String(idn.email).toLowerCase(), 'aigerim@gmail.com');
    assert.ok(idn.last_login_at, 'last_login_at заполнен');
    const u = ctx.db.prepare('SELECT last_login_at, last_login_method FROM users WHERE id = ?').get(user.id);
    assert.equal(u.last_login_method, 'google', 'последний вход — через Google (§6 Client.lastLogin)');
    assert.ok(Math.abs(Date.parse(u.last_login_at) - Date.parse(idn.last_login_at)) < 5000, u.last_login_at);
    assert.equal(flowsCount(ctx), 0, 'строка oauth_flows удалена');

    // запрос к token endpoint
    const tokenReqs = mock.requests.filter((r) => r.path === '/google/token');
    assert.equal(tokenReqs.length, 1);
    const tr = tokenReqs[0];
    assert.equal(tr.method, 'POST');
    assert.match(tr.headers['content-type'] || '', /application\/x-www-form-urlencoded/);
    assert.equal(tr.form.get('code'), 'code-123');
    assert.equal(tr.form.get('client_id'), G_ID);
    assert.equal(tr.form.get('client_secret'), G_SECRET);
    assert.equal(tr.form.get('redirect_uri'), 'http://localhost:3000/auth/google/callback');
    assert.equal(tr.form.get('grant_type'), 'authorization_code');
    const verifier = tr.form.get('code_verifier');
    assert.ok(verifier, 'code_verifier');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    assert.equal(challenge, s.authUrl.searchParams.get('code_challenge'), 'PKCE S256');
  });

  it('next из start сохраняется: /objects/5', async (t) => {
    const ctx = await env(t);
    const user = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const { res } = await googleLogin(ctx, { query: { next: '/objects/5' } });
    await assertLoggedIn(ctx, res, user.id, '/objects/5');
  });

  it('небезопасный next → редирект на /', async (t) => {
    const ctx = await env(t);
    const user = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const appHosts = [new URL(ctx.base).host, 'localhost:3000'];
    for (const next of ['//evil.com', 'https://evil.com', '/\\evil.com', 'evil.com', 'javascript:alert(1)', '/ok\r\nSet-Cookie: x=1']) {
      const { res } = await googleLogin(ctx, { query: { next } });
      assert.equal(res.status, 302, next);
      const raw = res.headers.get('location');
      assert.ok(!raw.startsWith('//') && !raw.startsWith('/\\'), `next=${JSON.stringify(next)} → ${raw}`);
      const u = new URL(raw, ctx.base);
      assert.ok(appHosts.includes(u.host), `next=${JSON.stringify(next)} увёл на ${u.host}`);
      assert.equal(u.pathname, '/', `next=${JSON.stringify(next)} → ${raw}`);
      assert.ok(sidFrom(res), 'вход всё равно выполнен');
      const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie: sidFrom(res) });
      assert.equal(me.body.user.id, user.id);
    }
  });

  it('повторный вход по subject работает и после смены почты пользователя', async (t) => {
    const ctx = await env(t);
    const user = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const first = await googleLogin(ctx);
    await assertLoggedIn(ctx, first.res, user.id);

    ctx.db.prepare('UPDATE users SET email = ? WHERE id = ?').run('aigerim.new@example.com', user.id);
    const second = await googleLogin(ctx, { claims: { email: 'other@gmail.com', email_verified: false } });
    await assertLoggedIn(ctx, second.res, user.id);
    const idn = identityOf(ctx, 'google', 'g-sub-1');
    assert.equal(idn.user_id, user.id);
    assert.equal(idn.email, 'other@gmail.com', 'email личности обновляется при входе');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM identities').get().n, 1);
  });

  it('неподтверждённая почта → no_access, без сессии и личности', async (t) => {
    const ctx = await env(t);
    ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    // В id_token Google email_verified — булево; строка "true" подтверждением не считается.
    for (const email_verified of [false, 'false', 'true', undefined]) {
      const { res } = await googleLogin(ctx, { claims: { email_verified } });
      assertLoginError(res, 'no_access', ctx.base);
      assert.equal(sidFrom(res), null);
    }
    assert.equal(identityOf(ctx, 'google', 'g-sub-1'), undefined);
    assert.equal(sessionsCount(ctx), 0);
  });

  it('неизвестная почта → no_access', async (t) => {
    const ctx = await env(t);
    ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const { res } = await googleLogin(ctx, { claims: { email: 'stranger@gmail.com' } });
    assertLoginError(res, 'no_access', ctx.base);
    assert.equal(sidFrom(res), null);
    assert.equal(sessionsCount(ctx), 0);
  });

  it('state не совпадает с cookie / нет cookie / неизвестный state → expired', async (t) => {
    const ctx = await env(t);
    ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const a = await oauthStart(ctx, 'google');
    const b = await oauthStart(ctx, 'google');
    mock.on('/google/token', () => ({ json: { id_token: makeIdToken(googleClaims(a.nonce)) } }));

    let res = await oauthCallback(ctx, 'google', { code: 'c', state: a.state }, b.cookie);
    assertLoginError(res, 'expired', ctx.base);
    assert.equal(sidFrom(res), null);

    res = await oauthCallback(ctx, 'google', { code: 'c', state: a.state }, '');
    assertLoginError(res, 'expired', ctx.base);

    res = await oauthCallback(ctx, 'google', { code: 'c' }, a.cookie);
    assertLoginError(res, 'expired', ctx.base);

    const fake = 'Z'.repeat(43);
    res = await oauthCallback(ctx, 'google', { code: 'c', state: fake }, `oflow=${fake}`);
    assertLoginError(res, 'expired', ctx.base);

    assert.equal(sessionsCount(ctx), 0);
    assert.equal(mock.requests.filter((r) => r.path === '/google/token').length, 0, 'обмен code не выполнялся');
  });

  it('повторное использование state → expired', async (t) => {
    const ctx = await env(t);
    const user = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const { s, res } = await googleLogin(ctx);
    await assertLoggedIn(ctx, res, user.id);
    const replay = await oauthCallback(ctx, 'google', { code: 'code-123', state: s.state }, s.cookie);
    assertLoginError(replay, 'expired', ctx.base);
    assert.equal(sidFrom(replay), null);
    assert.equal(sessionsCount(ctx), 1);
  });

  it('HEAD на start и callback → 404 без последствий: flow не создаётся и не расходуется, code не обменивается', async (t) => {
    const ctx = await env(t);
    const user = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const headStart = await ctx.get('/auth/google/start?next=%2F', { method: 'HEAD' });
    assert.equal(headStart.status, 404);
    assert.equal(findCookie(headStart, 'oflow'), undefined);
    assert.equal(flowsCount(ctx), 0, 'HEAD start не пишет oauth_flows');

    const s = await oauthStart(ctx, 'google');
    mock.on('/google/token', () => ({
      json: { access_token: 'ya29.test', token_type: 'Bearer', expires_in: 3599, id_token: makeIdToken(googleClaims(s.nonce)) },
    }));
    const qs = new URLSearchParams({ code: 'code-123', state: s.state }).toString();
    const head = await ctx.get(`/auth/google/callback?${qs}`, { method: 'HEAD', headers: { Cookie: s.cookie } });
    assert.equal(head.status, 404);
    assert.equal(sidFrom(head), null);
    assert.equal(mock.requests.filter((r) => r.path === '/google/token').length, 0, 'обмена code не было');
    assert.equal(flowsCount(ctx), 1, 'одноразовый state не израсходован');
    assert.equal(sessionsCount(ctx), 0);

    // настоящий GET после HEAD проходит
    const res = await oauthCallback(ctx, 'google', { code: 'code-123', state: s.state }, s.cookie);
    await assertLoggedIn(ctx, res, user.id);
  });

  it('просроченный flow → expired', async (t) => {
    const ctx = await env(t);
    ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const s = await oauthStart(ctx, 'google');
    ctx.db
      .prepare('UPDATE oauth_flows SET expires_at = ? WHERE state_hash = ?')
      .run(new Date(Date.now() - 1000).toISOString(), sha256hex(s.state));
    mock.on('/google/token', () => ({ json: { id_token: makeIdToken(googleClaims(s.nonce)) } }));
    const res = await oauthCallback(ctx, 'google', { code: 'c', state: s.state }, s.cookie);
    assertLoginError(res, 'expired', ctx.base);
    assert.equal(sessionsCount(ctx), 0);
  });

  it('state из flow другого провайдера → expired, обмен code не выполняется', async (t) => {
    const ctx = await env(t);
    ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const state = 'S'.repeat(43);
    ctx.db
      .prepare(
        `INSERT INTO oauth_flows (state_hash, provider, code_verifier, nonce, next_path, invite_hash, expires_at, created_at)
         VALUES (?, 'facebook', 'v', 'n', '/', NULL, ?, ?)`,
      )
      .run(sha256hex(state), new Date(Date.now() + 600_000).toISOString(), new Date().toISOString());
    const res = await oauthCallback(ctx, 'google', { code: 'c', state }, `oflow=${state}`);
    assertLoginError(res, 'expired', ctx.base);
    assert.equal(sidFrom(res), null);
    assert.equal(mock.requests.filter((r) => r.path === '/google/token').length, 0, 'обмен code не выполнялся');
  });

  it('code_verifier хранится только на сервере: в адресе Google — лишь code_challenge', async (t) => {
    const ctx = await env(t);
    const s = await oauthStart(ctx, 'google');
    const row = ctx.db.prepare('SELECT code_verifier, nonce FROM oauth_flows WHERE state_hash = ?').get(sha256hex(s.state));
    assert.match(row.code_verifier || '', /^[A-Za-z0-9_-]{43}$/, 'code_verifier — 32 байта base64url');
    assert.ok(!s.authUrl.href.includes(row.code_verifier), 'code_verifier не уходит в браузер');
    assert.equal(
      crypto.createHash('sha256').update(row.code_verifier).digest('base64url'),
      s.authUrl.searchParams.get('code_challenge'),
      'code_challenge = BASE64URL(SHA256(code_verifier))',
    );
    assert.equal(row.nonce, s.nonce, 'nonce из flow совпадает с отправленным Google');
    assert.notEqual(s.nonce, s.state, 'nonce и state — разные значения');
  });

  const BAD_TOKENS = [
    ['чужой nonce', { claims: { nonce: 'wrong-nonce' } }],
    ['нет nonce', { claims: { nonce: undefined } }],
    ['чужой aud', { claims: { aud: 'someone-else.apps.googleusercontent.com' } }],
    ['чужой iss', { claims: { iss: 'https://evil.example' } }],
    ['просроченный id_token', { claims: { exp: nowSec() - 3600, iat: nowSec() - 7200 } }],
    ['нет sub', { claims: { sub: undefined } }],
    ['token endpoint 500', { token: () => ({ status: 500, json: { error: 'internal' } }) }],
    ['token endpoint 400 invalid_grant', { token: () => ({ status: 400, json: { error: 'invalid_grant' } }) }],
    ['ответ без id_token', { token: () => ({ json: { access_token: 'x', token_type: 'Bearer' } }) }],
    ['мусор вместо id_token', { token: () => ({ json: { id_token: 'not-a-jwt' } }) }],
    ['не JSON', { token: () => ({ raw: '<html>oops</html>' }) }],
  ];
  for (const [name, opts] of BAD_TOKENS) {
    it(`${name} → failed&provider=google, без сессии`, async (t) => {
      const ctx = await env(t);
      ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
      const { res } = await googleLogin(ctx, opts);
      const u = assertLoginError(res, 'failed', ctx.base);
      assert.equal(u.searchParams.get('provider'), 'google');
      assert.equal(sidFrom(res), null);
      assert.equal(sessionsCount(ctx), 0);
      assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM identities').get().n, 0);
    });
  }

  it('iss без схемы (accounts.google.com) допустим', async (t) => {
    const ctx = await env(t);
    const user = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const { res } = await googleLogin(ctx, { claims: { iss: 'accounts.google.com' } });
    await assertLoggedIn(ctx, res, user.id);
  });

  it('error=access_denied от провайдера → cancelled', async (t) => {
    const ctx = await env(t);
    const s = await oauthStart(ctx, 'google');
    const res = await oauthCallback(ctx, 'google', { error: 'access_denied', state: s.state }, s.cookie);
    assertLoginError(res, 'cancelled', ctx.base);
    assert.equal(sidFrom(res), null);
    assert.equal(mock.requests.filter((r) => r.path === '/google/token').length, 0);
  });
});

// ---------------------------------------------------------------------------
describe('приглашения при входе', () => {
  it('invite привязывает новую личность к пользователю приглашения и гасится', async (t) => {
    const ctx = await env(t);
    const invited = ctx.app.createUser({ role: 'client', name: 'Гульнара' });
    const inv = ctx.app.createInvite(invited.id);

    const { s, res } = await googleLogin(ctx, {
      query: { invite: inv.token },
      claims: { sub: 'g-inv-1', email: 'gulnara.random@gmail.com' },
    });
    const row = ctx.db.prepare('SELECT invite_hash FROM oauth_flows').all();
    assert.equal(row.length, 0, 'flow удалён после callback');
    assert.ok(s.state);
    await assertLoggedIn(ctx, res, invited.id);
    assert.equal(identityOf(ctx, 'google', 'g-inv-1').user_id, invited.id);

    const used = ctx.db.prepare('SELECT used_at FROM invites WHERE token_hash = ?').get(sha256hex(inv.token));
    assert.ok(used && used.used_at, 'invite помечен использованным');
    assert.equal((await ctx.api('GET', `/api/invites/${inv.token}`)).status, 404);

    // повторно тем же invite с другой личностью — нельзя
    const again = await googleLogin(ctx, {
      query: { invite: inv.token },
      claims: { sub: 'g-inv-2', email: 'someone.else@gmail.com' },
    });
    assertLoginError(again.res, 'invite_invalid', ctx.base);
    assert.equal(sidFrom(again.res), null);
    assert.equal(identityOf(ctx, 'google', 'g-inv-2'), undefined);
  });

  it('start сохраняет sha256 приглашения во flow', async (t) => {
    const ctx = await env(t);
    const invited = ctx.app.createUser({ role: 'client', name: 'Гульнара' });
    const inv = ctx.app.createInvite(invited.id);
    const s = await oauthStart(ctx, 'google', { invite: inv.token });
    assert.equal(s.status, 302);
    const row = ctx.db.prepare('SELECT invite_hash FROM oauth_flows WHERE state_hash = ?').get(sha256hex(s.state));
    assert.equal(row.invite_hash, sha256hex(inv.token));
  });

  it('несуществующий invite → invite_invalid', async (t) => {
    const ctx = await env(t);
    ctx.app.createUser({ role: 'client', name: 'Гульнара' });
    const { res } = await googleLogin(ctx, {
      query: { invite: 'n'.repeat(43) },
      claims: { sub: 'g-x', email: 'x@gmail.com' },
    });
    assertLoginError(res, 'invite_invalid', ctx.base);
    assert.equal(sidFrom(res), null);
  });

  it('просроченный invite → invite_invalid', async (t) => {
    const ctx = await env(t);
    const invited = ctx.app.createUser({ role: 'client', name: 'Гульнара' });
    const inv = ctx.app.createInvite(invited.id);
    ctx.db
      .prepare('UPDATE invites SET expires_at = ? WHERE token_hash = ?')
      .run(new Date(Date.now() - 1000).toISOString(), sha256hex(inv.token));
    const { res } = await googleLogin(ctx, { query: { invite: inv.token }, claims: { sub: 'g-x', email: 'x@gmail.com' } });
    assertLoginError(res, 'invite_invalid', ctx.base);
  });

  it('личность, уже привязанная к A, не перепривязывается приглашением для B', async (t) => {
    const ctx = await env(t);
    const a = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const b = ctx.app.createUser({ role: 'client', name: 'Бекзат' });
    const first = await googleLogin(ctx, { claims: { sub: 'g-A' } });
    await assertLoggedIn(ctx, first.res, a.id);

    const invB = ctx.app.createInvite(b.id);
    const second = await googleLogin(ctx, { query: { invite: invB.token }, claims: { sub: 'g-A' } });
    await assertLoggedIn(ctx, second.res, a.id);
    assert.equal(identityOf(ctx, 'google', 'g-A').user_id, a.id);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM identities WHERE user_id = ?').get(b.id).n, 0);
    const check = await ctx.api('GET', `/api/invites/${invB.token}`);
    assert.equal(check.status, 200, 'приглашение B не израсходовано');
  });

  it('Google уже привязан: вход через Google со страницы своей ссылки гасит ссылку — «Войти в кабинет» по ней больше не входит', async (t) => {
    const ctx = await env(t);
    const a = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const first = await googleLogin(ctx, { claims: { sub: 'g-A' } });
    await assertLoggedIn(ctx, first.res, a.id);

    // новый телефон: Азина прислала ссылку, клиент нажал на её странице «Войти через Google»
    const inv = ctx.app.createInvite(a.id);
    const viaLink = await googleLogin(ctx, { query: { invite: inv.token }, claims: { sub: 'g-A' } });
    await assertLoggedIn(ctx, viaLink.res, a.id);
    const row = ctx.db.prepare('SELECT used_at FROM invites WHERE token_hash = ?').get(sha256hex(inv.token));
    assert.ok(row && row.used_at, 'ссылка погашена');
    assert.equal((await ctx.api('GET', `/api/invites/${inv.token}`)).status, 404);
    const sessionsBefore = sessionsCount(ctx);
    const post = await ctx.api('POST', `/api/invites/${inv.token}/login`);
    assertError(post, 404, 'invite_invalid');
    assert.equal(findCookie(post.res, 'sid'), undefined, 'без cookie sid');
    assert.equal(sessionsCount(ctx), sessionsBefore, 'сессия не создана');
  });

  it('клиент, добавленный Азиной с почтой Gmail, входит через Google без ссылки — по почте; в карточке Google с почтой', async (t) => {
    const ctx = await env(t, { devLogin: true });
    const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'azina@gmail.com' });
    const adminCookie = await devLogin(ctx, admin.id);
    const created = await ctx.api('POST', '/api/clients', { name: 'Айгерим', email: 'Aigerim.N@Gmail.com' }, { cookie: adminCookie });
    assert.equal(created.status, 201, created.text);
    const clientId = created.body.client.id;
    const inviteUrl = new URL(created.body.invite.url);

    const { res } = await googleLogin(ctx, { claims: { sub: 'g-aigerim', email: 'aigerim.n@gmail.com' } });
    const sid = await assertLoggedIn(ctx, res, clientId);
    const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie: sid });
    assert.equal(me.body.user.role, 'client');
    assert.equal(identityOf(ctx, 'google', 'g-aigerim').user_id, clientId);

    const list = await ctx.api('GET', '/api/clients', undefined, { cookie: adminCookie });
    const card = list.body.clients.find((c) => c.id === clientId);
    assert.deepEqual(
      card.identities.map((i) => ({ provider: i.provider, label: i.label })),
      [{ provider: 'google', label: 'aigerim.n@gmail.com' }],
    );
    // вход прошёл по почте (шаг 3): уже отправленная ссылка-приглашение гасится,
    // иначе 14 дней по ней можно было бы привязать к клиенту ещё один аккаунт Google
    const token = inviteUrl.pathname.split('/').pop();
    assert.equal((await ctx.api('GET', `/api/invites/${token}`)).status, 404);
    assert.equal(card.invite, null, 'в карточке нет действующей ссылки');
    const other = await googleLogin(ctx, { query: { invite: token }, claims: { sub: 'g-stranger', email: 'stranger@gmail.com' } });
    assertLoginError(other.res, 'invite_invalid', ctx.base);
    assert.equal(identityOf(ctx, 'google', 'g-stranger'), undefined);

    // новую ссылку Азина может выдать, когда второй аккаунт действительно нужен
    const fresh = await ctx.api('POST', `/api/clients/${clientId}/invite`, undefined, { cookie: adminCookie });
    assert.equal(fresh.status, 201);
    const second = await googleLogin(ctx, {
      query: { invite: new URL(fresh.body.invite.url).pathname.split('/').pop() },
      claims: { sub: 'g-aigerim-2', email: 'aigerim.work@gmail.com' },
    });
    await assertLoggedIn(ctx, second.res, clientId);
  });

  it('вход по почте гасит только приглашения этого пользователя', async (t) => {
    const ctx = await env(t);
    const a = ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const b = ctx.app.createUser({ role: 'client', name: 'Бекзат' });
    const invA = ctx.app.createInvite(a.id);
    const invB = ctx.app.createInvite(b.id);
    const { res } = await googleLogin(ctx, { claims: { sub: 'g-a', email: 'aigerim@gmail.com' } });
    await assertLoggedIn(ctx, res, a.id);
    assert.equal((await ctx.api('GET', `/api/invites/${invA.token}`)).status, 404);
    assert.equal((await ctx.api('GET', `/api/invites/${invB.token}`)).status, 200);
    // повторный вход уже привязанным аккаунтом (шаг 1) новую ссылку не трогает
    const invA2 = ctx.app.createInvite(a.id);
    const again = await googleLogin(ctx, { claims: { sub: 'g-a', email: 'aigerim@gmail.com' } });
    await assertLoggedIn(ctx, again.res, a.id);
    assert.equal((await ctx.api('GET', `/api/invites/${invA2.token}`)).status, 200);
  });

  it('приглашение важнее совпадения почты (шаг 2 раньше шага 3)', async (t) => {
    const ctx = await env(t);
    ctx.app.createUser({ role: 'client', name: 'Айгерим', email: 'aigerim@gmail.com' });
    const b = ctx.app.createUser({ role: 'client', name: 'Бекзат' });
    const invB = ctx.app.createInvite(b.id);
    const { res } = await googleLogin(ctx, { query: { invite: invB.token }, claims: { sub: 'g-new', email: 'aigerim@gmail.com' } });
    await assertLoggedIn(ctx, res, b.id);
  });
});

// ---------------------------------------------------------------------------
describe('«Отвязать» закрывает вход', () => {
  async function adminEnv(t) {
    const ctx = await env(t, { devLogin: true });
    const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'azina@gmail.com' });
    return { ctx, adminCookie: await devLogin(ctx, admin.id) };
  }
  const cardOf = async (ctx, adminCookie, id) =>
    (await ctx.api('GET', '/api/clients', undefined, { cookie: adminCookie })).body.clients.find((c) => c.id === id);

  it('почта в карточке = почта аккаунта Google: после отвязки тот же аккаунт не входит снова (no_access), почта убрана', async (t) => {
    const { ctx, adminCookie } = await adminEnv(t);
    const created = await ctx.api('POST', '/api/clients', { name: 'Айгерим', email: 'aigerim@gmail.com' }, { cookie: adminCookie });
    const clientId = created.body.client.id;
    const first = await googleLogin(ctx, { claims: { sub: 'g-aigerim', email: 'aigerim@gmail.com' } });
    const sid = await assertLoggedIn(ctx, first.res, clientId);

    const card = await cardOf(ctx, adminCookie, clientId);
    assert.equal(card.identities.length, 1);
    const d = await ctx.api('DELETE', `/api/clients/${clientId}/identities/${card.identities[0].id}`, undefined, { cookie: adminCookie });
    assert.equal(d.status, 204);
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie: sid })).status, 401, 'сессии удалены');

    const after = await cardOf(ctx, adminCookie, clientId);
    assert.equal(after.email, null, 'почта убрана из карточки');
    assert.deepEqual(after.identities, []);

    const again = await googleLogin(ctx, { claims: { sub: 'g-aigerim', email: 'aigerim@gmail.com' } });
    assertLoginError(again.res, 'no_access', ctx.base);
    assert.equal(sidFrom(again.res), null);
    assert.equal(identityOf(ctx, 'google', 'g-aigerim'), undefined, 'личность не создана заново');
  });

  it('почта в карточке другая: она остаётся, вход по ней — уже другим аккаунтом', async (t) => {
    const { ctx, adminCookie } = await adminEnv(t);
    const created = await ctx.api('POST', '/api/clients', { name: 'Бекзат', email: 'bekzat@gmail.com' }, { cookie: adminCookie });
    const clientId = created.body.client.id;
    const invite = new URL(created.body.invite.url).pathname.split('/').pop();
    // клиент вошёл по ссылке чужим (семейным) аккаунтом
    const wrong = await googleLogin(ctx, { query: { invite }, claims: { sub: 'g-family', email: 'family@gmail.com' } });
    await assertLoggedIn(ctx, wrong.res, clientId);

    const card = await cardOf(ctx, adminCookie, clientId);
    const d = await ctx.api('DELETE', `/api/clients/${clientId}/identities/${card.identities[0].id}`, undefined, { cookie: adminCookie });
    assert.equal(d.status, 204);
    assert.equal((await cardOf(ctx, adminCookie, clientId)).email, 'bekzat@gmail.com', 'почта карточки не тронута');

    const family = await googleLogin(ctx, { claims: { sub: 'g-family', email: 'family@gmail.com' } });
    assertLoginError(family.res, 'no_access', ctx.base);
    const own = await googleLogin(ctx, { claims: { sub: 'g-bekzat', email: 'bekzat@gmail.com' } });
    await assertLoggedIn(ctx, own.res, clientId);
  });
});

// ---------------------------------------------------------------------------
describe('start: неизвестный или выключенный провайдер', () => {
  it('неизвестный провайдер → /login?error=failed', async (t) => {
    const ctx = await env(t);
    const res = await ctx.get('/auth/facebook/start');
    assertLoginError(res, 'failed', ctx.base);
    assert.equal(findCookie(res, 'oflow'), undefined);
  });

  it('имя унаследованного свойства (/auth/constructor/start) → /login?error=failed без строки oauth_flows и без ошибки в логе', async (t) => {
    const errors = [];
    const logger = { ...console, error: (...args) => errors.push(args.join(' ')), warn() {}, info() {}, log() {} };
    const ctx = await env(t, { logger });
    for (const name of ['constructor', 'tostring', 'hasownproperty']) {
      const res = await ctx.get(`/auth/${name}/start`);
      assertLoginError(res, 'failed', ctx.base);
      assert.equal(findCookie(res, 'oflow'), undefined, name);
    }
    assert.equal(flowsCount(ctx), 0, 'oauth_flows не засоряется');
    assert.deepEqual(errors, [], 'нет ошибок сервера в логе');
  });

  it('Google без настроек: start → /login?error=failed, callback → failed&provider=google', async (t) => {
    const ctx = await env(t, { providers: {} });
    const p = await ctx.api('GET', '/api/auth/providers');
    assert.deepEqual(p.body.providers, []);
    const res = await ctx.get('/auth/google/start');
    assertLoginError(res, 'failed', ctx.base);
    assert.equal(findCookie(res, 'oflow'), undefined);
    assert.equal(flowsCount(ctx), 0);
    const cb = await oauthCallback(ctx, 'google', { code: 'c', state: 'x' }, 'oflow=x');
    const u = assertLoginError(cb, 'failed', ctx.base);
    assert.equal(u.searchParams.get('provider'), 'google');
    assert.equal(mock.requests.length, 0, 'провайдер не вызывался');
  });

  it('Apple убран: /auth/apple/* отвечает так же, как неизвестный провайдер, даже с прежними настройками apple', async (t) => {
    const legacy = { clientId: 'kz.baspana.cabinet.web', teamId: 'TEAM123456', keyId: 'KEY7654321', privateKey: 'pem' };
    const ctx = await env(t, { providers: { google: googleCfg(), apple: legacy } });
    const p = await ctx.api('GET', '/api/auth/providers');
    assert.deepEqual(p.body.providers, [{ id: 'google', name: 'Google' }], 'в списке только google');

    const outcome = async (res) => ({
      status: res.status,
      location: res.headers.get('location'),
      oflow: findCookie(res, 'oflow') ?? null,
      sid: findCookie(res, 'sid') ?? null,
      body: await res.text(),
    });
    const startOf = (name) => ctx.get(`/auth/${name}/start?next=%2Fobjects%2F1&invite=abc`);
    const apple = await startOf('apple');
    assertLoginError(apple, 'failed', ctx.base);
    assert.deepEqual(await outcome(apple), await outcome(await startOf('facebook')), 'start: как у неизвестного провайдера');
    assert.equal(locationOf(apple, ctx.base).searchParams.get('provider'), null, 'провайдер в ошибке не называется');

    // callback: ни GET, ни прежний POST (form_post) не обрабатываются — как у неизвестного провайдера
    const getCb = (name) => ctx.get(`/auth/${name}/callback?code=c&state=x`, { headers: { Cookie: 'oflow=x' } });
    const postCb = (name) =>
      ctx.get(`/auth/${name}/callback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: 'oflow=x' },
        body: 'code=c&state=x',
      });
    for (const send of [getCb, postCb]) {
      const a = await outcome(await send('apple'));
      const f = await outcome(await send('facebook'));
      assert.deepEqual(a, f, 'callback: как у неизвестного провайдера');
      assert.equal(a.status, 404);
      assert.equal(a.sid, null);
    }
    // POST на callback Google тоже не принимается: Google возвращает пользователя только GET-запросом
    const gPost = await postCb('google');
    assert.equal(gPost.status, 404);
    await gPost.arrayBuffer();
    // HEAD — тоже 404 (start и callback): без строки oauth_flows, обмена code и сессии
    for (const p of ['/auth/google/start', '/auth/google/callback?code=c&state=x', '/auth/apple/start']) {
      const head = await ctx.get(p, { method: 'HEAD', headers: { Cookie: 'oflow=x' } });
      assert.equal(head.status, 404, `HEAD ${p}`);
      assert.equal(findCookie(head, 'sid'), undefined);
      assert.equal(findCookie(head, 'oflow'), undefined);
    }

    assert.equal(flowsCount(ctx), 0, 'oauth_flows не засоряется');
    assert.equal(sessionsCount(ctx), 0);
    assert.equal(mock.requests.length, 0, 'провайдер не вызывался');
  });
});

// ---------------------------------------------------------------------------
describe('ограничение частоты', () => {
  const isTooMany = (res) => {
    const loc = res.headers.get('location');
    if (!loc) return false;
    const u = new URL(loc, 'http://x.invalid');
    return u.pathname === '/login' && u.searchParams.get('error') === 'too_many';
  };

  it('/auth/*: 60 запросов проходят, 61-й → /login?error=too_many', async (t) => {
    const ctx = await env(t);
    for (let i = 1; i <= 60; i++) {
      const res = await ctx.get('/auth/google/start');
      await res.arrayBuffer();
      assert.ok(!isTooMany(res), `запрос ${i} не должен блокироваться`);
    }
    const res = await ctx.get('/auth/google/start');
    assertLoginError(res, 'too_many', ctx.base);
    const cb = await oauthCallback(ctx, 'google', { code: 'c', state: 'x' }, 'oflow=x');
    assertLoginError(cb, 'too_many', ctx.base);
    // API, кроме /api/invites, не ограничивается этим счётчиком
    const p = await ctx.api('GET', '/api/auth/providers');
    assert.equal(p.status, 200);
  });

  it('/api/invites/*: 61-й запрос → 429', async (t) => {
    const ctx = await env(t);
    for (let i = 1; i <= 60; i++) {
      const r = await ctx.api('GET', `/api/invites/token${i}`);
      assert.equal(r.status, 404, `запрос ${i}`);
    }
    const r = await ctx.api('GET', '/api/invites/token61');
    assertError(r, 429, 'too_many');
  });

  it('без trustProxy X-Forwarded-For игнорируется (подмена не обходит лимит)', async (t) => {
    const ctx = await env(t);
    for (let i = 1; i <= 60; i++) {
      const res = await ctx.get('/auth/google/start', { headers: { 'X-Forwarded-For': `198.51.100.${i}` } });
      await res.arrayBuffer();
    }
    const res = await ctx.get('/auth/google/start', { headers: { 'X-Forwarded-For': '198.51.100.250' } });
    assertLoginError(res, 'too_many', ctx.base);
  });

  it('с trustProxy лимит считается по X-Forwarded-For', async (t) => {
    const ctx = await env(t, { trustProxy: true });
    for (let i = 1; i <= 60; i++) {
      const res = await ctx.get('/auth/google/start', { headers: { 'X-Forwarded-For': '203.0.113.1' } });
      await res.arrayBuffer();
    }
    const blocked = await ctx.get('/auth/google/start', { headers: { 'X-Forwarded-For': '203.0.113.1' } });
    assertLoginError(blocked, 'too_many', ctx.base);
    const other = await ctx.get('/auth/google/start', { headers: { 'X-Forwarded-For': '203.0.113.2' } });
    assert.equal(other.status, 302);
    assert.ok(!isTooMany(other), 'другой IP не заблокирован');
  });
});
