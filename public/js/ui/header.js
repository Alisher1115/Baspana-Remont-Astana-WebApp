// Шапка: логотип (домик + надпись), разделы для владельца, «Рус / Қаз», имя (→ /settings) и «Выйти»
// (в демо «Выйти» нет: входа там нет, страница всегда открыта владельцем).
import { h, icon, mount, preserveFocus } from '../dom.js';
import { post, errorText } from '../api.js';
import { DEMO } from '../config.js';
import { t } from '../i18n/index.js';
import { langSwitch } from './lang-switch.js';
import { toast } from './toast.js';

/**
 * renderHeader({ user, path, onLoggedOut })
 * Без пользователя и на экранах входа шапки нет (экран входа рисует свою бордовую панель).
 */
export function renderHeader({ user, path, onLoggedOut }) {
  const header = document.getElementById('site-header');
  if (!header) return;
  const authScreen = path === '/login' || path.startsWith('/invite/');
  if (!user || authScreen) {
    header.hidden = true;
    header.className = 'site-header';
    header.replaceChildren();
    return;
  }

  preserveFocus(() => draw(header, { user, path, onLoggedOut }));
}

function draw(header, { user, path, onLoggedOut }) {
  const isAdmin = user.role === 'admin';
  header.hidden = false;
  header.className = ['site-header', isAdmin && 'site-header--admin'].filter(Boolean).join(' ');

  const brand = h(
    'a',
    { class: 'brand', href: '/', 'aria-label': t('header.home') },
    h('img', { class: 'brand__mark', src: '/img/mark-dark.webp', alt: '', width: 183, height: 144 }),
    h('img', { class: 'brand__wordmark', src: '/img/wordmark-dark.webp', alt: '', width: 506, height: 120 }),
  );

  let nav = null;
  if (isAdmin) {
    const objectsActive = path === '/' || path.startsWith('/objects/');
    const clientsActive = path === '/clients';
    nav = h(
      'nav',
      { class: 'site-nav', 'aria-label': t('nav.label') },
      h('a', {
        class: 'site-nav__link',
        href: '/',
        'aria-current': objectsActive ? 'page' : null,
        text: t('nav.objects'),
      }),
      h('a', {
        class: 'site-nav__link',
        href: '/clients',
        'aria-current': clientsActive ? 'page' : null,
        text: t('nav.clients'),
      }),
    );
  }

  const settings = h(
    'a',
    {
      class: 'site-header__user',
      href: '/settings',
      'aria-label': t('header.settings', { name: user.name }),
      'aria-current': path === '/settings' ? 'page' : null,
      dataset: { focusKey: 'header-settings' },
    },
    icon('user', 'icon site-header__user-icon'),
    h('span', { class: 'site-header__name', text: user.name }),
  );

  const logout = DEMO ? null : logoutButton(onLoggedOut);

  mount(
    header,
    h(
      'div',
      { class: 'site-header__inner' },
      h('a', { class: 'skip-link', href: '#app', text: t('header.skip') }),
      brand,
      nav,
      h('div', { class: 'site-header__tools' }, langSwitch({ place: 'header' }), settings, logout),
    ),
  );
}

function logoutButton(onLoggedOut) {
  const logout = h('button', {
    class: 'btn btn--ghost site-header__logout',
    type: 'button',
    text: t('header.logout'),
  });
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    try {
      await post('/api/auth/logout', undefined, { redirectOn401: false });
      onLoggedOut();
    } catch (err) {
      if (err && err.status === 401) {
        onLoggedOut();
        return;
      }
      logout.disabled = false;
      toast(`${t('header.logoutFailed')} ${errorText(err)}`, { variant: 'error' });
    }
  });
  return logout;
}
