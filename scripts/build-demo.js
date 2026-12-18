// Сборка демо-версии кабинета для страницы-артефакта Claude: node scripts/build-demo.js
// Результат — dist/demo/ (собирается заново при каждом запуске):
//  • копия public/;
//  • js/router.js ← demo/router-hash.js (маршруты в location.hash), js/config.js ← demo/config.js;
//  • js/demo/{shim,store,boot}.js и js/demo/seed.json — «сервер» внутри страницы;
//  • index.html: относительные пути, вход через js/demo/boot.js, <meta name="claude:search">;
//  • в JS и CSS абсолютные пути к картинкам → относительные.
// Без зависимостей: только node:fs, node:path.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DEMO_DIR = path.join(ROOT, 'demo');
const OUT = path.join(ROOT, 'dist', 'demo');

const SEARCH_META =
  'Кабинет ремонтной компании: владелец по каждому объекту записывает доходы и расходы и прикладывает фото чеков. ' +
  'Над записями — крупное уравнение остатка «Внесено − Потрачено = Остаток», ниже две таблицы: «Доходы» и «Расходы». ' +
  'Белая страница с бордовыми и золотыми акцентами и казахским орнаментом. ' +
  'Похоже на учёт расходов на ремонт, смету или бухгалтерскую книгу по заказам.';

function fail(message) {
  console.error(`build-demo: ${message}`);
  process.exit(1);
}

function rel(file) {
  return path.relative(OUT, file).split(path.sep).join('/');
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** Имена экспортов модуля (export const/let/function/class и export { … }). */
function exportNames(source) {
  const names = new Set();
  for (const m of source.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    names.add(m[1]);
  }
  for (const m of source.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  return names;
}

/**
 * Замена и оригинал экспортируют одно и то же: без экспорта из оригинала не загрузятся модули демо,
 * а лишний экспорт замены (например, DEMO) приложение могло бы импортировать — и сломался бы кабинет на сервере.
 */
function checkExports(originalFile, replacementFile) {
  const original = exportNames(fs.readFileSync(originalFile, 'utf8'));
  const replacement = exportNames(fs.readFileSync(replacementFile, 'utf8'));
  const missing = [...original].filter((name) => !replacement.has(name));
  if (missing.length) {
    fail(
      `${path.relative(ROOT, replacementFile)} не экспортирует ${missing.join(', ')} ` +
        `(есть в ${path.relative(ROOT, originalFile)}). Добавьте их в замену.`,
    );
  }
  const extra = [...replacement].filter((name) => !original.has(name));
  if (extra.length) {
    fail(
      `${path.relative(ROOT, originalFile)} не экспортирует ${extra.join(', ')} ` +
        `(есть в ${path.relative(ROOT, replacementFile)}). Добавьте их в оригинал — с поведением кабинета на сервере.`,
    );
  }
}

// Абсолютные пути к файлам сайта → относительные.
function rewriteJs(source) {
  return source.replace(/(['"`])\/img\//g, '$1img/');
}

function rewriteCss(source) {
  return source.replace(/url\(\s*(['"]?)\/img\//g, 'url($1../img/');
}

function rewriteManifest(source) {
  return source
    .replace(/"\/img\//g, '"img/')
    .replace(/"(start_url|scope)"\s*:\s*"\/"/g, '"$1": "./"');
}

function escapeAttr(value) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function rewriteIndex(html) {
  const appScript = /<script\s+type="module"\s+src="\/?js\/app\.js"\s*><\/script>/;
  if (!appScript.test(html)) fail('в public/index.html не найден <script type="module" src="/js/app.js">');
  let out = html.replace(appScript, '<script type="module" src="js/demo/boot.js"></script>');
  out = out.replace(/(\s(?:href|src))="\/(css|img|js)\//g, '$1="$2/');
  out = out.replace(/(\shref)="\/manifest\.webmanifest"/g, '$1="manifest.webmanifest"');
  const meta = `<meta name="claude:search" content="${escapeAttr(SEARCH_META)}">`;
  if (/<meta\s+name="claude:search"/.test(out)) {
    out = out.replace(/<meta\s+name="claude:search"[^>]*>/, meta);
  } else {
    if (!/<\/title>/.test(out)) fail('в public/index.html нет <title>');
    out = out.replace(/<\/title>/, `</title>\n${meta}`);
  }
  const leftovers = out.match(/\s(?:href|src)="\/(?!\/)[^"]*"/g);
  if (leftovers) console.warn(`build-demo: в index.html остались абсолютные пути: ${leftovers.join(' ')}`);
  return out;
}

// ---------------------------------------------------------------------------

if (OUT !== path.join(ROOT, 'dist', 'demo') || path.basename(OUT) !== 'demo') fail(`неожиданная папка сборки ${OUT}`);
for (const file of ['router-hash.js', 'config.js', 'shim.js', 'store.js', 'boot.js', 'seed.json']) {
  if (!fs.existsSync(path.join(DEMO_DIR, file))) fail(`нет файла demo/${file}`);
}
checkExports(path.join(PUBLIC_DIR, 'js', 'router.js'), path.join(DEMO_DIR, 'router-hash.js'));
checkExports(path.join(PUBLIC_DIR, 'js', 'config.js'), path.join(DEMO_DIR, 'config.js'));
JSON.parse(fs.readFileSync(path.join(DEMO_DIR, 'seed.json'), 'utf8'));

// 1. Чистая папка и копия public/.
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.cpSync(PUBLIC_DIR, OUT, { recursive: true });

// 2. Замены и «сервер» внутри страницы.
fs.copyFileSync(path.join(DEMO_DIR, 'router-hash.js'), path.join(OUT, 'js', 'router.js'));
fs.copyFileSync(path.join(DEMO_DIR, 'config.js'), path.join(OUT, 'js', 'config.js'));
fs.mkdirSync(path.join(OUT, 'js', 'demo'), { recursive: true });
for (const file of ['shim.js', 'store.js', 'boot.js', 'seed.json']) {
  fs.copyFileSync(path.join(DEMO_DIR, file), path.join(OUT, 'js', 'demo', file));
}

// 3. Пути в JS, CSS, манифесте; index.html.
for (const file of walk(OUT)) {
  const ext = path.extname(file);
  if (ext !== '.js' && ext !== '.css' && ext !== '.webmanifest') continue;
  const source = fs.readFileSync(file, 'utf8');
  const next = ext === '.js' ? rewriteJs(source) : ext === '.css' ? rewriteCss(source) : rewriteManifest(source);
  if (next !== source) fs.writeFileSync(file, next);
  if (ext === '.js') {
    const abs = next.match(/(['"`])\/(css|js|fonts?)\/[^'"`]*\1/g);
    if (abs) console.warn(`build-demo: ${rel(file)}: абсолютные пути ${abs.join(' ')}`);
  }
}
const indexFile = path.join(OUT, 'index.html');
fs.writeFileSync(indexFile, rewriteIndex(fs.readFileSync(indexFile, 'utf8')));

// 4. Список файлов.
const files = walk(OUT)
  .map((file) => ({ name: rel(file), size: fs.statSync(file).size }))
  .sort((a, b) => a.name.localeCompare(b.name));
const width = Math.max(...files.map((f) => f.name.length));
let total = 0;
for (const f of files) {
  total += f.size;
  console.log(`${f.name.padEnd(width)}  ${String(f.size).padStart(9)} B`);
}
console.log(`${'—'.repeat(width + 13)}`);
console.log(`${`${files.length} файлов`.padEnd(width)}  ${String(total).padStart(9)} B  (${(total / 1024).toFixed(1)} KiB)`);
console.log(`Готово: ${path.relative(ROOT, OUT).split(path.sep).join('/')}/`);
