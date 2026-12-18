// Роутинг демо-версии через location.hash — замена public/js/router.js с теми же экспортами
// и поведением. Страница-артефакт живёт в песочнице: между её адресом и location.hash
// передаётся только простое «#имя» (буквы, цифры, дефис), пути History API недоступны.
//
// Путь приложения       ↔  хэш
//   /                   ↔  без хэша или #objects
//   /objects/<id>       ↔  #object-<id>
//   /clients            ↔  #clients
//   /settings           ↔  #preferences   («settings» занято claude.ai)
//   /login, /invite/…   →  /              (входа в демо нет)
//   другой путь         ↔  #not-found     (экран «Не найдено»)
// Query (?…) в хэш не попадает: он живёт в памяти до следующего перехода.

const routes = [];
let notFoundHandler = null;
const hooks = { before: [], after: [] };

let current = null; // { controller, cleanups }
let renderCount = 0;
let renderedPath = null; // путь приложения последней отрисовки
let currentSearch = ''; // «?…» текущего экрана (только в памяти)

// Имена, которые использует сам claude.ai: такой хэш не наш — экран не меняем.
const RESERVED = /^(settings|sidebar|customize|upgrade|downloads|comment-.*)$/i;
const NAME_RE = /^[A-Za-z0-9-]+$/;

/** route('/objects/:id', handler). handler(ctx) рисует экран в #app. */
export function route(pattern, handler) {
  const keys = [];
  const source = pattern.replace(/\/:([A-Za-z]+)/g, (_, key) => {
    keys.push(key);
    return '/([^/]+)';
  });
  routes.push({ re: new RegExp(`^${source}/?$`), keys, handler });
}

export function notFound(handler) {
  notFoundHandler = handler;
}

export function beforeEach(fn) {
  hooks.before.push(fn);
}

export function afterEach(fn) {
  hooks.after.push(fn);
}

// ---------- путь ↔ хэш ----------

function hashName() {
  const raw = String(location.hash || '').replace(/^#/, '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function isRouteName(name) {
  return (
    name === '' ||
    name === 'objects' ||
    name === 'login' ||
    name === 'clients' ||
    name === 'preferences' ||
    name === 'not-found' ||
    /^object-[A-Za-z0-9-]+$/.test(name)
  );
}

function nameToPath(name) {
  if (name === '' || name === 'objects' || name === 'login') return '/';
  if (name === 'clients') return '/clients';
  if (name === 'preferences') return '/settings';
  const m = /^object-([A-Za-z0-9-]+)$/.exec(name);
  if (m) return `/objects/${m[1]}`;
  return '/not-found';
}

function isAuthPath(pathname) {
  return pathname === '/login' || pathname.startsWith('/invite/');
}

function pathToName(pathname) {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (p === '/' || p === '' || isAuthPath(p)) return 'objects';
  if (p === '/clients') return 'clients';
  if (p === '/settings') return 'preferences';
  const m = /^\/objects\/([^/]+)$/.exec(p);
  if (m) {
    let id = '';
    try {
      id = decodeURIComponent(m[1]);
    } catch {
      id = '';
    }
    if (NAME_RE.test(id)) return `object-${id}`;
  }
  return 'not-found';
}

/** Путь приложения по текущему хэшу. Чужой (зарезервированный) хэш — экран не меняется. */
function appPath() {
  const name = hashName();
  if (RESERVED.test(name)) return renderedPath || '/';
  return nameToPath(name);
}

/** Адрес страницы: в песочнице location.origin бывает "null", поэтому — из href. */
function pageUrl() {
  return new URL(location.href);
}

export function currentPath() {
  return appPath() + currentSearch;
}

/** Переход внутри приложения. replace — заменить запись истории (редиректы). */
export function navigate(to, { replace = false } = {}) {
  const page = pageUrl();
  const url = new URL(to, page.href);
  if (url.origin !== page.origin) {
    if (replace) location.replace(url.href);
    else location.assign(url.href);
    return;
  }
  if (isServerPath(url.pathname)) {
    // В демо сервера нет: такой переход увёл бы страницу из приложения.
    console.warn(`[демо] переход на ${url.pathname} недоступен`);
    return;
  }
  const name = pathToName(url.pathname);
  currentSearch = isAuthPath(url.pathname) ? '' : url.search;
  setHash(name, replace);
  render({ initial: false });
}

function setHash(name, replace) {
  const target = `#${name}`;
  if (location.hash === target) return;
  if (replace) location.replace(target);
  else location.hash = name;
}

function isServerPath(pathname) {
  return pathname.startsWith('/auth/') || pathname.startsWith('/api/') || pathname.startsWith('/notify/');
}

// ---------- отрисовка (как в router.js) ----------

function teardown() {
  if (!current) return;
  current.controller.abort();
  for (const fn of current.cleanups.splice(0)) {
    try {
      fn();
    } catch (err) {
      console.error(err);
    }
  }
  current = null;
}

function match(pathname) {
  for (const r of routes) {
    const m = r.re.exec(pathname);
    if (!m) continue;
    const params = {};
    try {
      r.keys.forEach((key, i) => {
        params[key] = decodeURIComponent(m[i + 1]);
      });
    } catch {
      return null;
    }
    return { handler: r.handler, params };
  }
  return null;
}

function render({ initial }) {
  teardown();
  renderCount += 1;
  const token = renderCount;
  const controller = new AbortController();
  const cleanups = [];
  current = { controller, cleanups };

  const path = appPath();
  renderedPath = path;
  const found = match(path);
  const app = document.getElementById('app');
  const ctx = {
    root: app,
    path,
    query: new URLSearchParams(currentSearch),
    params: found ? found.params : {},
    signal: controller.signal,
    initial,
    onCleanup: (fn) => cleanups.push(fn),
    isActive: () => token === renderCount && !controller.signal.aborted,
  };

  for (const fn of hooks.before) fn(ctx);
  if (!ctx.isActive()) return; // хук сделал редирект

  app.replaceChildren();
  if (!initial) {
    window.scrollTo(0, 0);
    app.focus({ preventScroll: true });
  }

  const handler = found ? found.handler : notFoundHandler;
  try {
    handler(ctx);
  } catch (err) {
    console.error(err);
  }
  if (ctx.isActive()) for (const fn of hooks.after) fn(ctx);
}

// ---------- ссылки и история ----------

function focusAnchor(el) {
  el.scrollIntoView({ block: 'start' });
  el.focus({ preventScroll: true });
}

function onLinkClick(event) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!link || link.target || link.hasAttribute('download')) return;
  const href = link.getAttribute('href') || '';

  // Якорь этой страницы («Перейти к содержимому» → #app): прокрутить и перевести фокус,
  // не трогая хэш — иначе он стал бы маршрутом.
  if (href.startsWith('#')) {
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // оставить как есть
    }
    const el = id && !isRouteName(id) ? document.getElementById(id) : null;
    if (el) {
      event.preventDefault();
      focusAnchor(el);
    }
    return;
  }

  // Внутренние ссылки приложения — абсолютные пути «/…» (как в router.js).
  if (!href.startsWith('/') || href.startsWith('//')) return;
  const url = new URL(href, pageUrl().href);
  if (isServerPath(url.pathname)) return;
  event.preventDefault();
  const to = url.pathname + url.search;
  if (to === currentPath()) {
    render({ initial: false });
    return;
  }
  navigate(to);
}

function onHashChange() {
  const name = hashName();
  if (RESERVED.test(name)) return; // хэш claude.ai, не наш
  // Якорь на элемент страницы, а не маршрут — экран не перерисовываем.
  if (!isRouteName(name) && document.getElementById(name)) return;
  // Переход, который уже отрисовал navigate(), тоже вызывает hashchange — пропускаем.
  if (nameToPath(name) === renderedPath) return;
  currentSearch = '';
  render({ initial: false });
}

export function start() {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  document.addEventListener('click', onLinkClick);
  window.addEventListener('hashchange', onHashChange);
  render({ initial: true });
}
