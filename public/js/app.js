// Точка входа интерфейса: язык, сессия, маршруты (SPEC §13), шапка.
import { mount } from './dom.js';
import { setUnauthorizedHandler } from './api.js';
import { initLang, onLangChange } from './i18n/index.js';
import { getUser, setUser, loadSession, applyUserLanguage } from './session.js';
import { route, notFound, beforeEach, afterEach, navigate, start, currentPath } from './router.js';
import { safeNextPath } from './format.js';
import { closeAllDialogs } from './ui/dialog.js';
import { renderHeader } from './ui/header.js';
import { loading, loadError } from './ui/states.js';
import { loginView } from './views/login.js';
import { inviteView } from './views/invite.js';
import { objectsView } from './views/objects.js';
import { objectView } from './views/object.js';
import { clientsView } from './views/clients.js';
import { settingsView } from './views/settings.js';
import { notFoundView } from './views/not-found.js';

let started = false;

function isAuthPath(path) {
  return path === '/login' || path.startsWith('/invite/');
}

function loginUrl() {
  const path = currentPath();
  return path && path !== '/' ? `/login?next=${encodeURIComponent(path)}` : '/login';
}

function onLoggedOut() {
  setUser(null);
  closeAllDialogs();
  navigate('/login', { replace: true });
}

// 401 от любого запроса → /login?next=<текущий путь> (SPEC §13).
setUnauthorizedHandler(() => {
  setUser(null);
  if (isAuthPath(location.pathname)) return;
  closeAllDialogs();
  navigate(loginUrl(), { replace: true });
});

function updateHeader() {
  renderHeader({ user: getUser(), path: location.pathname, onLoggedOut });
}

function registerRoutes() {
  route('/login', loginView);
  route('/invite/:token', inviteView);
  route('/', objectsView);
  route('/objects/:id', objectView);
  route('/clients', clientsView);
  route('/settings', settingsView);
  notFound(notFoundView);

  beforeEach((ctx) => {
    closeAllDialogs();
    document.documentElement.classList.toggle('is-auth', isAuthPath(ctx.path));
    const user = getUser();
    if (!user && !isAuthPath(ctx.path)) {
      navigate(loginUrl(), { replace: true });
      return;
    }
    if (user && ctx.path === '/login') {
      navigate(safeNextPath(ctx.query.get('next')) || '/', { replace: true });
      return;
    }
    if (user && user.role !== 'admin' && ctx.path === '/clients') {
      navigate('/', { replace: true });
    }
  });
  afterEach(updateHeader);
  onLangChange(updateHeader);
}

async function boot() {
  initLang(null);
  const app = document.getElementById('app');
  mount(app, loading());
  try {
    const user = await loadSession();
    // Вошедший: язык профиля (или выбранный до входа — он уходит в профиль).
    if (user) await applyUserLanguage();
  } catch (err) {
    mount(app, loadError(err, boot));
    return;
  }
  if (!started) {
    started = true;
    registerRoutes();
    start();
  }
}

boot();
