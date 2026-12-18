// Роутинг через History API: перехват внутренних ссылок, popstate, очистка экрана.

const routes = [];
let notFoundHandler = null;
const hooks = { before: [], after: [] };

let current = null; // { controller, cleanups }
let renderCount = 0;
let renderedPath = null; // pathname + search последней отрисовки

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

export function currentPath() {
  return location.pathname + location.search;
}

/** Переход внутри приложения. replace — заменить запись истории (редиректы). */
export function navigate(to, { replace = false } = {}) {
  const url = new URL(to, location.origin);
  if (url.origin !== location.origin || isServerPath(url.pathname)) {
    if (replace) location.replace(url.href);
    else location.assign(url.href);
    return;
  }
  const target = url.pathname + url.search + url.hash;
  if (replace) history.replaceState(null, '', target);
  else history.pushState(null, '', target);
  render({ initial: false });
}

// Пути, которые отдаёт сервер, а не интерфейс: переход на них — обычной навигацией.
// /privacy — HTML-страница политики конфиденциальности с сервера (SPEC §5.7).
function isServerPath(pathname) {
  return (
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/notify/') ||
    pathname === '/privacy' ||
    pathname === '/privacy/'
  );
}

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

  const url = new URL(location.href);
  renderedPath = url.pathname + url.search;
  const found = match(url.pathname);
  const app = document.getElementById('app');
  const ctx = {
    root: app,
    path: url.pathname,
    query: url.searchParams,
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

function onLinkClick(event) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!link || link.target || link.hasAttribute('download')) return;
  if (link.origin !== location.origin || isServerPath(link.pathname)) return;
  // Ссылка на якорь этой же страницы (например, «Перейти к содержимому») — обычное поведение.
  if (link.hash && link.pathname === location.pathname && link.search === location.search) return;
  event.preventDefault();
  const to = link.pathname + link.search + link.hash;
  if (to === currentPath() && !link.hash) {
    render({ initial: false });
    return;
  }
  navigate(to);
}

export function start() {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  document.addEventListener('click', onLinkClick);
  window.addEventListener('popstate', () => {
    // Переход по якорю (#app) тоже вызывает popstate — экран не перерисовываем.
    if (location.pathname + location.search === renderedPath) return;
    render({ initial: false });
  });
  render({ initial: true });
}
