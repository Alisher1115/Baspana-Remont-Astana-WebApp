// Статика из public/, SPA-маршруты, защита от выхода за папку, MIME, заголовки безопасности, удаление Instagram.
// Контракт: docs/SPEC.md (v2) §1, §2, §5.4 «Заголовки», «Статика», §13.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, ROOT, PUBLIC_DIR, CSP, assertSecurityHeaders, assertError } from './helpers.js';

const INDEX = path.join(PUBLIC_DIR, 'index.html');

const MIME = {
  '.html': /^text\/html; ?charset=utf-8$/i,
  '.css': /^text\/css; ?charset=utf-8$/i,
  '.js': /^(text|application)\/javascript; ?charset=utf-8$/i,
  '.mjs': /^(text|application)\/javascript; ?charset=utf-8$/i,
  '.json': /^application\/json; ?charset=utf-8$/i,
  '.png': /^image\/png$/i,
  '.webp': /^image\/webp$/i,
  '.jpg': /^image\/jpeg$/i,
  '.svg': /^image\/svg\+xml(; ?charset=utf-8)?$/i,
  '.ico': /^image\/(x-icon|vnd\.microsoft\.icon)$/i,
  '.woff2': /^font\/woff2$/i,
  '.txt': /^text\/plain; ?charset=utf-8$/i,
  '.webmanifest': /^application\/(manifest\+json|json); ?charset=utf-8$/i,
};

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const urlOf = (file) => '/' + path.relative(PUBLIC_DIR, file).split(path.sep).map(encodeURIComponent).join('/');

describe('статика и SPA (§5.4)', () => {
  let ctx;
  before(async () => {
    ctx = await start();
  });
  after(async () => {
    await ctx.close();
  });

  it('файлы из §2/§13 на месте; instagram.svg удалён', () => {
    const missing = [

      'index.html',
      'manifest.webmanifest',
      'css/styles.css',
      'img/logo-light.webp',
      'img/logo-dark.webp',
      'img/mark-dark.webp',
      'img/mark-light.webp',
      'img/wordmark-dark.webp',
      'img/favicon-32.png',
      'img/favicon-48.png',
      'img/apple-touch-icon.png',
      'img/icon-192.png',
      'img/icon-512.png',
      'img/google.svg',
      'img/ornament-band-gold.webp',
      'img/ornament-band-light.webp',
      'img/ornament-motif-gold.webp',
      'img/ornament-motif-light.webp',
      'js/i18n/index.js',
      'js/i18n/ru.js',
      'js/i18n/kk.js',
    ].filter((f) => !fs.existsSync(path.join(PUBLIC_DIR, f)));
    assert.deepEqual(missing, [], 'нет файлов в public/');
    assert.ok(!fs.existsSync(path.join(PUBLIC_DIR, 'img', 'instagram.svg')), 'public/img/instagram.svg удалён');
    assert.ok(!fs.existsSync(path.join(PUBLIC_DIR, 'img', 'apple.svg')), 'public/img/apple.svg удалён (вход только через Google)');
  });

  it('SPA: пути без расширения → index.html, Cache-Control no-cache, заголовки безопасности', async () => {
    const index = fs.readFileSync(INDEX);
    for (const p of ['/', '/login', '/login?error=no_access', '/objects/5', '/invite/abc', '/clients', '/settings', '/some/deep/path']) {
      const res = await ctx.get(p);
      const body = Buffer.from(await res.arrayBuffer());
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type') || '', MIME['.html'], p);
      assert.match(res.headers.get('cache-control') || '', /no-cache/, p);
      assertSecurityHeaders(res.headers, p);
      assert.ok(body.equals(index), `${p} → public/index.html`);
    }
  });

  it('HEAD / → 200 без тела', async () => {
    const r = await ctx.raw({ method: 'HEAD', path: '/', headers: { Host: 'localhost' } });
    assert.equal(r.status, 200);
    assert.equal(r.buffer.length, 0);
    assert.match(r.headers['content-type'] || '', /^text\/html/);
  });

  it('файлы отдаются как есть, MIME по расширению (текстовые — charset=utf-8), no-cache', async () => {
    const files = walk(PUBLIC_DIR).filter((f) => MIME[path.extname(f).toLowerCase()]);
    assert.ok(files.length >= 5, 'в public/ есть файлы');
    const seen = new Set();
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      if (seen.has(ext) && !file.endsWith('index.html')) continue; // по одному файлу на расширение
      seen.add(ext);
      const res = await ctx.get(urlOf(file));
      const body = Buffer.from(await res.arrayBuffer());
      assert.equal(res.status, 200, urlOf(file));
      assert.match(res.headers.get('content-type') || '', MIME[ext], `${urlOf(file)}: ${res.headers.get('content-type')}`);
      assert.match(res.headers.get('cache-control') || '', /no-cache/, urlOf(file));
      assertSecurityHeaders(res.headers, urlOf(file));
      assert.ok(body.equals(fs.readFileSync(file)), `${urlOf(file)}: содержимое файла`);
    }
  });

  it('неизвестный файл с расширением → 404', async () => {
    for (const p of ['/nope.js', '/img/nope.png', '/css/missing.css', '/favicon.ico.bak']) {
      const res = await ctx.get(p);
      await res.arrayBuffer();
      assert.equal(res.status, 404, p);
      assertSecurityHeaders(res.headers, p);
    }
  });

  it('выход за папку public/ (.., %2e%2e, обратные слэши, NUL) → 404, файлы проекта не отдаются', async () => {
    const pkg = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8');
    const attempts = [
      '/../package.json',
      '/../../package.json',
      '/%2e%2e/package.json',
      '/%2E%2E/package.json',
      '/img/..%2f..%2fpackage.json',
      '/img/%2e%2e/%2e%2e/package.json',
      '/img/..\\..\\package.json',
      '/img/%5c..%5c..%5cpackage.json',
      '/..%5cpackage.json',
      '/index.html%00.png',
      '/%00',
      '/css/..%2f..%2fserver%2fapp.js',
      '/....//package.json',
    ];
    for (const p of attempts) {
      const r = await ctx.raw({ path: p, headers: { Host: 'localhost' } });
      assert.equal(r.status, 404, `${p}: ${r.status}`);
      assert.ok(!r.text.includes('"scripts"') && !r.text.includes(pkg.slice(0, 40)), `${p}: содержимое package.json не отдаётся`);
      assert.ok(!r.text.includes('createApp'), `${p}: исходники сервера не отдаются`);
    }
  });

  it('/api, /auth, /notify не подменяются index.html', async () => {
    const index = fs.readFileSync(INDEX, 'utf8');
    const api = await ctx.api('GET', '/api/unknown');
    assert.equal(api.status, 401, 'неизвестный /api без сессии → 401 (§5.4)');
    assert.ok(!api.text.includes(index.slice(0, 60)));
    for (const p of ['/auth/unknown', '/auth/google/nope', '/notify/unknown']) {
      const res = await ctx.get(p);
      const text = await res.text();
      assert.ok(!(res.status === 200 && text === index), `${p} не должен отдавать index.html`);
      assertSecurityHeaders(res.headers, p);
      assert.match(res.headers.get('cache-control') || '', /no-store/, `${p}: no-store`);
    }
  });

  it('заголовки безопасности: JSON, ошибки, редиректы', async () => {
    const ok = await ctx.api('GET', '/api/auth/providers');
    assert.equal(ok.status, 200);
    assertSecurityHeaders(ok.headers, 'JSON');
    assert.match(ok.headers.get('cache-control') || '', /no-store/);
    const err = await ctx.api('GET', '/api/objects');
    assertError(err, 401, 'unauthorized');
    assertSecurityHeaders(err.headers, 'ошибка');
    const redirect = await ctx.get('/auth/google/start');
    assert.ok([302, 303].includes(redirect.status));
    assertSecurityHeaders(redirect.headers, 'редирект');
    assert.match(redirect.headers.get('cache-control') || '', /no-store/);
    assert.equal(redirect.headers.get('content-security-policy'), CSP);
  });

  it('index.html: без inline-скриптов и стилей (CSP), язык, theme-color', () => {
    const html = fs.readFileSync(INDEX, 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(html), 'нет inline <script>');
    assert.ok(!/<style\b/i.test(html), 'нет <style>');
    assert.ok(!/\sstyle\s*=/i.test(html), 'нет style="…"');
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'нет обработчиков on*=');
    assert.match(html, /<html[^>]*\blang="(ru|kk)"/i, '<html lang>');
    assert.match(html, /<meta[^>]+name="theme-color"[^>]+content="#7A1C25"/i, 'theme-color #7A1C25');
  });
});

// Настройки и документация для людей в корне проекта: в них тоже не должно остаться следов
// убранных способов входа (SPEC.md не проверяем — в §1 Apple и Instagram названы намеренно).
const ROOT_TEXT_FILES = ['.gitignore', '.env.example', 'README.md', 'docs/DEPLOY.md'];

describe('Instagram удалён отовсюду (§1)', () => {
  it('нет упоминаний в server/, public/, scripts/, demo/', () => {
    const textExt = new Set(['.js', '.mjs', '.html', '.css', '.json', '.webmanifest', '.svg', '.txt', '.md']);
    const offenders = [];
    for (const dir of ['server', 'public', 'scripts', 'demo']) {
      for (const f of walk(path.join(ROOT, dir))) {
        if (!textExt.has(path.extname(f).toLowerCase())) continue;
        if (/instagram/i.test(fs.readFileSync(f, 'utf8'))) offenders.push(path.relative(ROOT, f));
      }
      for (const f of walk(path.join(ROOT, dir))) if (/instagram/i.test(path.basename(f))) offenders.push(path.relative(ROOT, f));
    }
    assert.deepEqual(offenders, [], 'файлы с «instagram»');
  });

  it('нет упоминаний в .gitignore, .env.example, README.md, docs/DEPLOY.md', () => {
    const offenders = ROOT_TEXT_FILES.filter((rel) => /instagram/i.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')));
    assert.deepEqual(offenders, [], 'файлы с «instagram»');
  });
});

describe('вход только через Google: Apple убран (§1)', () => {
  // Допустимо: apple-touch-icon (иконка для экрана «Домой» на iPhone) и -apple-system в списке шрифтов.
  const ALLOWED = /apple-touch-icon|-apple-system/gi;

  it('нет упоминаний в server/, public/, scripts/, demo/', () => {
    const textExt = new Set(['.js', '.mjs', '.html', '.css', '.json', '.webmanifest', '.svg', '.txt', '.md']);
    const offenders = [];
    for (const dir of ['server', 'public', 'scripts', 'demo']) {
      for (const f of walk(path.join(ROOT, dir))) {
        const rel = path.relative(ROOT, f);
        if (/apple/i.test(path.basename(f).replace(ALLOWED, ''))) offenders.push(rel);
        if (!textExt.has(path.extname(f).toLowerCase())) continue;
        if (/apple/i.test(fs.readFileSync(f, 'utf8').replace(ALLOWED, ''))) offenders.push(rel);
      }
    }
    assert.deepEqual(offenders, [], 'файлы с «apple»');
  });

  it('нет упоминаний в .gitignore, .env.example, README.md, docs/DEPLOY.md (ни «apple», ни ключей .p8)', () => {
    const offenders = [];
    for (const rel of ROOT_TEXT_FILES) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(ALLOWED, '');
      if (/apple/i.test(text)) offenders.push(`${rel}: apple`);
      if (/\.p8\b/i.test(text)) offenders.push(`${rel}: .p8 (ключ Apple)`);
    }
    assert.deepEqual(offenders, []);
  });
});
