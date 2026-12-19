// Вход по одноразовой ссылке (WhatsApp): превью не гасят ссылку, вход — только явным POST, ровно один раз;
// сессии клиента 180 дней со скользящим продлением, владельца — 30 дней; миграция рабочей базы;
// инструменты владельца: последний вход, активные входы, «Выйти на всех устройствах».
// Контракт: docs/SPEC.md §4, §5.3, §5.4, §6 «Вход и профиль», «Клиенты», §13.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import {
  start,
  SERVER_DIR,
  devLogin,
  findCookie,
  getSetCookies,
  sha256hex,
  assertError,
  fakeClock,
} from './helpers.js';

const PUBLIC_URL = 'https://cabinet.example.kz';
const DAY_MS = 24 * 60 * 60 * 1000;
const CLIENT_MAX_AGE = String(180 * 24 * 60 * 60); // 15552000
const OWNER_MAX_AGE = String(30 * 24 * 60 * 60); // 2592000

const loginPath = (token) => `/api/invites/${token}/login`;
const inviteRow = (ctx, token) => ctx.db.prepare('SELECT * FROM invites WHERE token_hash = ?').get(sha256hex(token));
const sessionsOf = (ctx, userId) => ctx.db.prepare('SELECT * FROM sessions WHERE user_id = ?').all(userId);
const sessionsCount = (ctx) => ctx.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
const sessionRow = (ctx, cookie) =>
  ctx.db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256hex(cookie.slice('sid='.length)));

/** Вход по ссылке: POST с CSRF-заголовком (по умолчанию в ctx.api). Возвращает ответ и cookie "sid=…". */
async function linkLogin(ctx, token, opts) {
  const r = await ctx.api('POST', loginPath(token), undefined, opts);
  const sid = findCookie(r.res, 'sid');
  return { r, sid, cookie: sid && sid.value ? `sid=${sid.value}` : null };
}

async function setup(t, options = {}) {
  const ctx = await start({ publicUrl: PUBLIC_URL, devLogin: true, ...options });
  t.after(ctx.close);
  const admin = ctx.app.createUser({ role: 'admin', name: 'Азина', email: 'owner@example.com' });
  const client = ctx.app.createUser({ role: 'client', name: 'Айгерим', phone: '+7 701 000 00 01' });
  return { ctx, admin, client };
}

// ---------------------------------------------------------------------------
describe('ссылка для входа: превью (GET/HEAD) её не гасят (§5.3)', () => {
  it('GET и HEAD /invite/<token>, /api/invites/<token> и /api/invites/<token>/login — без сессии и без used_at', async (t) => {
    const { ctx, client } = await setup(t);
    const { token } = ctx.app.createInvite(client.id);
    const reads = [
      ['GET', `/invite/${token}`],
      ['HEAD', `/invite/${token}`],
      ['GET', `/api/invites/${token}`],
      ['HEAD', `/api/invites/${token}`],
      ['GET', loginPath(token)],
      ['HEAD', loginPath(token)],
    ];
    for (let round = 0; round < 3; round++) {
      for (const [method, p] of reads) {
        const r = await ctx.raw({ method, path: p, headers: { Host: 'cabinet.example.kz', 'User-Agent': 'WhatsApp/2.24' } });
        assert.ok(r.status < 500, `${method} ${p}: ${r.status}`);
        assert.equal(getSetCookies(r).filter((c) => c.startsWith('sid=')).length, 0, `${method} ${p}: без cookie sid`);
        if (p.startsWith('/invite/')) assert.equal(r.status, 200, `${method} ${p} — страница интерфейса`);
      }
    }
    assert.equal(inviteRow(ctx, token).used_at, null, 'ссылка не погашена');
    assert.equal(sessionsCount(ctx), 0, 'сессий нет');
    const check = await ctx.api('GET', `/api/invites/${token}`);
    assert.deepEqual(check.body, { valid: true, name: 'Айгерим', linkLogin: true });
  });

  it('POST без X-Requested-With или с чужим Origin → 403 csrf, ссылка цела', async (t) => {
    const { ctx, client } = await setup(t);
    const { token } = ctx.app.createInvite(client.id);
    assertError(await ctx.api('POST', loginPath(token), undefined, { headers: { 'X-Requested-With': null } }), 403, 'csrf');
    assertError(await ctx.api('POST', loginPath(token), undefined, { headers: { Origin: 'https://evil.example' } }), 403, 'csrf');
    assert.equal(inviteRow(ctx, token).used_at, null);
    assert.equal(sessionsCount(ctx), 0);
    // совпадающий Origin — вход проходит
    const ok = await ctx.api('POST', loginPath(token), undefined, { headers: { Origin: ctx.base } });
    assert.equal(ok.status, 200, ok.text);
  });
});

// ---------------------------------------------------------------------------
describe('POST /api/invites/:token/login (§5.3)', () => {
  it('клиент входит: 200 {user}, cookie sid на 180 дней, ссылка погашена; второй раз → 404 invite_invalid', async (t) => {
    const clock = fakeClock();
    const { ctx, client } = await setup(t, { now: clock.now });
    const { token } = ctx.app.createInvite(client.id);
    const { r, sid, cookie } = await linkLogin(ctx, token);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.user.id, client.id);
    assert.equal(r.body.user.role, 'client');
    assert.equal(r.body.user.hasGoogle, false, 'Google не привязан');
    assert.ok(sid && sid.value, 'cookie sid');
    assert.equal(sid.attrs.httponly, true);
    assert.equal(String(sid.attrs.samesite).toLowerCase(), 'lax');
    assert.equal(sid.attrs.path, '/');
    assert.equal(sid.attrs.secure, true, 'Secure при https');
    assert.equal(sid.attrs['max-age'], CLIENT_MAX_AGE);
    assert.match(r.headers.get('cache-control') || '', /no-store/);

    const me = await ctx.api('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.id, client.id);
    assert.equal(Date.parse(sessionRow(ctx, cookie).expires_at), clock.ms + 180 * DAY_MS, 'в БД — 180 дней');
    assert.equal(inviteRow(ctx, token).used_at, clock.iso(), 'ссылка погашена');
    assert.deepEqual(sessionsOf(ctx, client.id).map((s) => s.token_hash), [sha256hex(sid.value)], 'в БД — только sha256');

    const again = await linkLogin(ctx, token);
    assertError(again.r, 404, 'invite_invalid');
    assert.equal(again.r.body.valid, false);
    assert.equal(again.sid, undefined, 'без cookie');
    assert.equal(sessionsOf(ctx, client.id).length, 1, 'новой сессии нет');
    assertError(await ctx.api('GET', `/api/invites/${token}`), 404, 'invite_invalid');
  });

  it('два одновременных POST по одной ссылке → ровно одна сессия, второй получает invite_invalid', async (t) => {
    const { ctx, client } = await setup(t);
    for (let i = 0; i < 5; i++) {
      const { token } = ctx.app.createInvite(client.id);
      const results = await Promise.all([linkLogin(ctx, token), linkLogin(ctx, token), linkLogin(ctx, token)]);
      const ok = results.filter((x) => x.r.status === 200);
      assert.equal(ok.length, 1, `ровно один вход: ${results.map((x) => x.r.status)}`);
      for (const x of results.filter((y) => y.r.status !== 200)) {
        assertError(x.r, 404, 'invite_invalid');
        assert.equal(x.sid, undefined);
      }
    }
    assert.equal(sessionsOf(ctx, client.id).length, 5, 'по одной сессии на ссылку');
  });

  it('неизвестная, использованная, просроченная, битая ссылка → 404 invite_invalid, без сессии', async (t) => {
    const clock = fakeClock();
    const { ctx, client } = await setup(t, { now: clock.now });
    const used = ctx.app.createInvite(client.id).token;
    ctx.db.prepare('UPDATE invites SET used_at = ? WHERE token_hash = ?').run(clock.iso(), sha256hex(used));
    const other = ctx.app.createUser({ role: 'client', name: 'Бекзат' });
    const expired = ctx.app.createInvite(other.id).token;
    clock.advance(7 * 24 * 60 + 1); // 7 дней и минута
    for (const token of ['x'.repeat(43), used, expired, '%E0%A4%A', 'a'.repeat(300)]) {
      const { r, sid } = await linkLogin(ctx, token);
      assertError(r, 404, 'invite_invalid');
      assert.equal(sid, undefined, token);
    }
    assert.equal(sessionsCount(ctx), 0);
  });

  it('ссылка действует 7 дней: за минуту до конца срока — вход проходит', async (t) => {
    const clock = fakeClock();
    const { ctx, client } = await setup(t, { now: clock.now });
    const inv = ctx.app.createInvite(client.id);
    assert.equal(Date.parse(inv.expiresAt), clock.ms + 7 * DAY_MS, 'срок — 7 дней');
    clock.advance(7 * 24 * 60 - 1);
    const { r } = await linkLogin(ctx, inv.token);
    assert.equal(r.status, 200, r.text);
  });

  it('ссылка владельца: вход по ссылке запрещён (403), ссылка не гасится — владелец входит только через Google', async (t) => {
    const { ctx, admin } = await setup(t);
    const { token } = ctx.app.createInvite(admin.id);
    const check = await ctx.api('GET', `/api/invites/${token}`);
    assert.deepEqual(check.body, { valid: true, name: 'Азина', linkLogin: false });
    const { r, sid } = await linkLogin(ctx, token);
    assertError(r, 403, 'forbidden');
    assert.equal(sid, undefined);
    assert.equal(sessionsCount(ctx), 0);
    assert.equal(inviteRow(ctx, token).used_at, null, 'ссылка осталась для входа через Google');
  });

  it('вход по ссылке заменяет прежнюю сессию этого браузера', async (t) => {
    const { ctx, admin, client } = await setup(t);
    const ownerCookie = await devLogin(ctx, admin.id);
    const { token } = ctx.app.createInvite(client.id);
    const { r, cookie } = await linkLogin(ctx, token, { cookie: ownerCookie });
    assert.equal(r.status, 200, r.text);
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie: ownerCookie })).status, 401, 'прежняя сессия удалена');
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie })).body.user.id, client.id);
  });

  it('частота: GET и POST /api/invites/* — общий лимит 60 за 15 минут, 61-й POST → 429', async (t) => {
    const { ctx } = await setup(t);
    for (let i = 1; i <= 60; i++) {
      const r = i % 2 ? await ctx.api('POST', loginPath(`token${i}`)) : await ctx.api('GET', `/api/invites/token${i}`);
      assert.equal(r.status, 404, `запрос ${i}`);
    }
    const r = await ctx.api('POST', loginPath('token61'));
    assertError(r, 429, 'too_many');
    assert.ok(Number(r.headers.get('retry-after')) > 0, 'Retry-After');
  });

  it('токен не попадает в журнал даже при внутренней ошибке', async (t) => {
    const lines = [];
    const logger = { log() {}, info() {}, warn() {}, error: (...args) => lines.push(args.map(String).join(' ')) };
    const { ctx, client } = await setup(t, { logger });
    const { token } = ctx.app.createInvite(client.id);
    ctx.db.exec('DROP TABLE invites'); // любой сбой БД во время входа
    const r = await ctx.api('POST', loginPath(token));
    assertError(r, 500, 'internal');
    assert.ok(lines.length > 0, 'ошибка записана в журнал');
    assert.ok(lines.some((l) => l.includes('/api/invites/…/login')), lines.join('\n'));
    assert.ok(!lines.some((l) => l.includes(token)), 'токена в журнале нет');
    const { logPath } = await import(pathToFileURL(path.join(SERVER_DIR, 'app.js')).href);
    assert.equal(logPath(`/invite/${token}`), '/invite/…');
    assert.equal(logPath('/api/objects/1'), '/api/objects/1');
  });
});

// ---------------------------------------------------------------------------
describe('сессии: клиент — 180 дней со скользящим сроком, владелец — 30 дней (§5.4)', () => {
  it('клиент: продление не чаще раза в сутки, cookie получает новый Max-Age; 180 дней без посещений — выход', async (t) => {
    const clock = fakeClock();
    const { ctx, client } = await setup(t, { now: clock.now });
    const { cookie, sid } = await linkLogin(ctx, ctx.app.createInvite(client.id).token);
    const me = () => ctx.api('GET', '/api/auth/me', undefined, { cookie });
    const created = sessionRow(ctx, cookie).expires_at;

    clock.advance(60); // через час — без записи в БД и без Set-Cookie
    let r = await me();
    assert.equal(r.status, 200);
    assert.equal(findCookie(r.res, 'sid'), undefined, 'в тот же день cookie не обновляется');
    assert.equal(sessionRow(ctx, cookie).expires_at, created, 'срок в БД не переписан');

    clock.advance(25 * 60); // прошло больше суток — продлеваем
    r = await me();
    assert.equal(r.status, 200);
    const renewed = findCookie(r.res, 'sid');
    assert.ok(renewed, 'Set-Cookie sid при продлении');
    assert.equal(renewed.value, sid.value, 'тот же токен');
    assert.equal(renewed.attrs['max-age'], CLIENT_MAX_AGE);
    assert.equal(renewed.attrs.httponly, true);
    assert.equal(renewed.attrs.secure, true);
    assert.equal(Date.parse(sessionRow(ctx, cookie).expires_at), clock.ms + 180 * DAY_MS, 'срок — 180 дней от сейчас');

    // Продлевает любой запрос API с сессией, в том числе с ошибкой
    clock.advance(2 * 24 * 60);
    r = await ctx.api('GET', '/api/objects/999999', undefined, { cookie });
    assert.equal(r.status, 404);
    assert.ok(findCookie(r.res, 'sid'), 'продлено и при ответе 404');

    clock.advance(179 * 24 * 60); // 179 дней без посещений — ещё действует
    r = await me();
    assert.equal(r.status, 200);
    assert.ok(findCookie(r.res, 'sid'), 'и снова продлена');

    clock.advance(180 * 24 * 60 + 1); // 180 дней и минута — истекла
    assertError(await me(), 401, 'unauthorized');
  });

  it('выход клиента очищает cookie, а не продлевает её', async (t) => {
    const clock = fakeClock();
    const { ctx, client } = await setup(t, { now: clock.now });
    const { cookie } = await linkLogin(ctx, ctx.app.createInvite(client.id).token);
    clock.advance(3 * 24 * 60);
    const r = await ctx.api('POST', '/api/auth/logout', undefined, { cookie });
    assert.equal(r.status, 204);
    const sids = getSetCookies(r).filter((c) => c.startsWith('sid='));
    assert.equal(sids.length, 1, sids.join(' | '));
    assert.match(sids[0], /Max-Age=0/);
  });

  it('владелец: 30 дней от входа, без продления', async (t) => {
    const clock = fakeClock();
    const { ctx, admin } = await setup(t, { now: clock.now });
    const r0 = await ctx.api('POST', '/api/auth/dev-login', { userId: admin.id });
    const sid = findCookie(r0.res, 'sid');
    assert.equal(sid.attrs['max-age'], OWNER_MAX_AGE);
    const cookie = `sid=${sid.value}`;
    assert.equal(Date.parse(sessionRow(ctx, cookie).expires_at), clock.ms + 30 * DAY_MS);
    for (let week = 1; week <= 4; week++) {
      clock.advance(7 * 24 * 60); // посещения раз в неделю — 28 дней
      const r = await ctx.api('GET', '/api/auth/me', undefined, { cookie });
      assert.equal(r.status, 200);
      assert.equal(findCookie(r.res, 'sid'), undefined, 'сессия владельца не продлевается');
    }
    clock.advance(2 * 24 * 60); // ровно 30 дней от входа
    assertError(await ctx.api('GET', '/api/auth/me', undefined, { cookie }), 401, 'unauthorized');
  });

  it('клиент, ставший владельцем: его сессия действует не дольше 30 дней от входа', async (t) => {
    const clock = fakeClock();
    const { ctx, client } = await setup(t, { now: clock.now });
    const { cookie } = await linkLogin(ctx, ctx.app.createInvite(client.id).token);
    ctx.db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(client.id);
    clock.advance(29 * 24 * 60);
    const r = await ctx.api('GET', '/api/auth/me', undefined, { cookie });
    assert.equal(r.status, 200);
    assert.equal(findCookie(r.res, 'sid'), undefined, 'не продлевается');
    clock.advance(2 * 24 * 60);
    assertError(await ctx.api('GET', '/api/auth/me', undefined, { cookie }), 401, 'unauthorized');
  });
});

// ---------------------------------------------------------------------------
describe('владелец: последний вход, активные входы, «Выйти на всех устройствах» (§6 «Клиенты», §13)', () => {
  it('Client.lastLogin и activeSessions; DELETE /api/clients/:id/sessions удаляет только сессии этого клиента', async (t) => {
    const clock = fakeClock();
    const { ctx, admin, client } = await setup(t, { now: clock.now });
    const other = ctx.app.createUser({ role: 'client', name: 'Бекзат' });
    const ownerCookie = await devLogin(ctx, admin.id);
    const card = async (id) =>
      (await ctx.api('GET', '/api/clients', undefined, { cookie: ownerCookie })).body.clients.find((c) => c.id === id);

    let c = await card(client.id);
    assert.equal(c.lastLogin, null, 'ещё не входил(а)');
    assert.equal(c.activeSessions, 0);

    const first = await linkLogin(ctx, ctx.app.createInvite(client.id).token);
    clock.advance(10);
    const second = await linkLogin(ctx, ctx.app.createInvite(client.id).token);
    const otherLogin = await linkLogin(ctx, ctx.app.createInvite(other.id).token);
    c = await card(client.id);
    assert.deepEqual(c.lastLogin, { at: clock.iso(), method: 'link' });
    assert.equal(c.activeSessions, 2);
    // dev-вход не меняет «последний вход» (только ссылка и Google)
    await devLogin(ctx, client.id);
    c = await card(client.id);
    assert.equal(c.activeSessions, 3);
    assert.deepEqual(c.lastLogin, { at: clock.iso(), method: 'link' });

    // только владелец
    assertError(await ctx.api('DELETE', `/api/clients/${client.id}/sessions`, undefined, { cookie: first.cookie }), 403, 'forbidden');
    assertError(await ctx.api('DELETE', `/api/clients/${client.id}/sessions`), 401, 'unauthorized');
    assertError(await ctx.api('DELETE', `/api/clients/${client.id}/sessions`, undefined, { cookie: ownerCookie, headers: { 'X-Requested-With': null } }), 403, 'csrf');
    assertError(await ctx.api('DELETE', `/api/clients/${admin.id}/sessions`, undefined, { cookie: ownerCookie }), 404, 'not_found');
    assertError(await ctx.api('DELETE', '/api/clients/999999/sessions', undefined, { cookie: ownerCookie }), 404, 'not_found');
    assert.equal(sessionsOf(ctx, client.id).length, 3, 'ничего не удалено');

    const d = await ctx.api('DELETE', `/api/clients/${client.id}/sessions`, undefined, { cookie: ownerCookie });
    assert.equal(d.status, 204);
    assert.equal(sessionsOf(ctx, client.id).length, 0);
    for (const ck of [first.cookie, second.cookie]) {
      assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie: ck })).status, 401, 'клиент вышел везде');
    }
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie: otherLogin.cookie })).status, 200, 'другой клиент не затронут');
    assert.equal((await ctx.api('GET', '/api/auth/me', undefined, { cookie: ownerCookie })).status, 200, 'владелец не затронут');
    c = await card(client.id);
    assert.equal(c.activeSessions, 0);
    assert.deepEqual(c.lastLogin, { at: clock.iso(), method: 'link' }, 'последний вход остаётся');
    assert.equal((await card(other.id)).activeSessions, 1);
  });
});

// ---------------------------------------------------------------------------
/** Файл БД во временной папке; open() запускает кабинет на нём. Папка удаляется после закрытия кабинета. */
function tempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baspana-migrate-'));
  const dbPath = path.join(dir, 'app.db');
  const opened = [];
  t.after(async () => {
    for (const ctx of opened) await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  return {
    dbPath,
    async open(options = {}) {
      const ctx = await start({ dbPath, ...options });
      opened.push(ctx);
      return ctx;
    },
  };
}

describe('миграция рабочей базы (§4): база прежней схемы (user_version 1)', () => {
  it('сессии и ссылки остаются действующими, строки не теряются, последний вход Google переносится', async (t) => {
    const { MIGRATIONS, SCHEMA_VERSION } = await import(pathToFileURL(path.join(SERVER_DIR, 'db.js')).href);
    assert.ok(SCHEMA_VERSION >= 2);
    const { dbPath, open } = tempDb(t);

    // База в том виде, в каком она сейчас на сервере: только миграция 1.
    const now = Date.now();
    const iso = (ms) => new Date(ms).toISOString();
    const old = new DatabaseSync(dbPath);
    old.exec('PRAGMA foreign_keys = ON');
    old.exec('PRAGMA journal_mode = WAL');
    old.exec(MIGRATIONS[0]);
    old.exec('PRAGMA user_version = 1');
    const addUser = old.prepare(
      'INSERT INTO users (role, name, email, phone, lang, notify, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
    );
    const adminId = Number(addUser.run('admin', 'Азина', 'owner@example.com', '', 'ru', iso(now), iso(now)).lastInsertRowid);
    const googleId = Number(addUser.run('client', 'Айгерим', 'aigerim@gmail.com', '', 'kk', iso(now), iso(now)).lastInsertRowid);
    const newId = Number(addUser.run('client', 'Бекзат', null, '+7 701', 'ru', iso(now), iso(now)).lastInsertRowid);
    const lastGoogle = iso(now - 3 * DAY_MS);
    old.prepare('INSERT INTO identities (user_id, provider, subject, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(googleId, 'google', 'g-1', 'aigerim@gmail.com', iso(now - 10 * DAY_MS), lastGoogle);
    const addSession = old.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)');
    // прежние сессии — 30 дней от входа
    addSession.run(sha256hex('owner-token'), adminId, iso(now + 20 * DAY_MS), iso(now - 10 * DAY_MS));
    addSession.run(sha256hex('client-token'), googleId, iso(now + 25 * DAY_MS), iso(now - 5 * DAY_MS));
    // отправленная ранее ссылка (ещё 14 дней) — действует до своего срока
    old.prepare('INSERT INTO invites (token_hash, user_id, expires_at, used_at, created_at) VALUES (?, ?, ?, NULL, ?)')
      .run(sha256hex('old-link'), newId, iso(now + 12 * DAY_MS), iso(now - 2 * DAY_MS));
    const counts = (db) =>
      Object.fromEntries(['users', 'identities', 'sessions', 'invites'].map((tb) => [tb, db.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get().n]));
    const before = counts(old);
    old.close();

    const ctx = await open({ publicUrl: PUBLIC_URL });
    assert.equal(ctx.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.deepEqual(counts(ctx.db), before, 'строки на месте');

    const owner = await ctx.api('GET', '/api/auth/me', undefined, { cookie: 'sid=owner-token' });
    assert.equal(owner.status, 200, 'владелец не вышел');
    assert.equal(findCookie(owner.res, 'sid'), undefined, 'сессия владельца не продлевается');
    const client = await ctx.api('GET', '/api/auth/me', undefined, { cookie: 'sid=client-token' });
    assert.equal(client.status, 200, 'клиент не вышел');
    assert.equal(client.body.user.hasGoogle, true);
    assert.equal(findCookie(client.res, 'sid')?.attrs['max-age'], CLIENT_MAX_AGE, 'сессия клиента продлена до 180 дней');

    assert.deepEqual((await ctx.api('GET', '/api/invites/old-link')).body, { valid: true, name: 'Бекзат', linkLogin: true });
    const login = await linkLogin(ctx, 'old-link');
    assert.equal(login.r.status, 200, 'по старой ссылке можно войти без Google');

    const ownerCookie = `sid=owner-token`;
    const list = (await ctx.api('GET', '/api/clients', undefined, { cookie: ownerCookie })).body.clients;
    const byId = new Map(list.map((c) => [c.id, c]));
    assert.deepEqual(byId.get(googleId).lastLogin, { at: lastGoogle, method: 'google' }, 'последний вход Google перенесён');
    assert.equal(byId.get(newId).lastLogin.method, 'link');
    assert.equal(byId.get(googleId).activeSessions, 1);

    // CHECK на новом столбце
    assert.throws(() => ctx.db.prepare("UPDATE users SET last_login_method = 'sms' WHERE id = ?").run(newId));
  });

  it('повторный запуск на той же базе ничего не меняет', async (t) => {
    const { dbPath, open } = tempDb(t);
    const a = await start({ dbPath });
    const u = a.app.createUser({ role: 'client', name: 'Айгерим' });
    const { token } = a.app.createInvite(u.id);
    const version = a.db.prepare('PRAGMA user_version').get().user_version;
    await a.close();
    const b = await open();
    assert.equal(b.db.prepare('PRAGMA user_version').get().user_version, version);
    assert.equal((await linkLogin(b, token)).r.status, 200);
  });
});
