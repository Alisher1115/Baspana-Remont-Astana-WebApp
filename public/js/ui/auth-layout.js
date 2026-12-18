// Раскладка экранов входа и приглашения (SPEC §13): слева бордовая панель с логотипом
// и формулой «Внесено − Потрачено = Остаток», справа — переключатель языка и содержимое.
// На телефоне панель — полоса сверху с логотипом.
import { h } from '../dom.js';
import { BRAND_NAME, PROVIDERS } from '../config.js';
import { MINUS } from '../format.js';
import { t } from '../i18n/index.js';
import { langSwitch } from './lang-switch.js';

export function authLayout(...content) {
  return h(
    'div',
    { class: 'auth' },
    h(
      'div',
      { class: 'auth__panel' },
      h('img', {
        class: 'auth__logo',
        src: '/img/logo-light.webp',
        alt: BRAND_NAME,
        width: 720,
        height: 621,
        decoding: 'async',
        fetchPriority: 'high',
      }),
      h(
        'p',
        { class: 'auth__formula' },
        h('span', { class: 'auth__term', text: t('eq.income') }),
        ' ',
        h('span', { class: 'auth__term' }, h('span', { class: 'auth__op', text: MINUS }), ' ', t('eq.expense')),
        ' ',
        h(
          'span',
          { class: 'auth__term auth__term--result' },
          h('span', { class: 'auth__op', text: '=' }),
          ' ',
          t('eq.balance'),
        ),
      ),
    ),
    h(
      'div',
      { class: 'auth__main' },
      h('div', { class: 'auth__top' }, langSwitch({ place: 'auth' })),
      h('div', { class: 'auth__content' }, ...content),
    ),
  );
}

/**
 * Кнопки провайдеров — обычные ссылки на /auth/:provider/start (SPEC §5.1).
 * providers — из GET /api/auth/providers; неизвестные id пропускаются.
 */
export function providerButtons(providers, { next = '/', invite = null } = {}) {
  const known = providers.filter((p) => p && Object.prototype.hasOwnProperty.call(PROVIDERS, p.id));
  return h(
    'div',
    { class: 'providers' },
    known.map((p) => {
      const params = new URLSearchParams();
      if (next && next !== '/') params.set('next', next);
      if (invite) params.set('invite', invite);
      const query = params.toString();
      return h(
        'a',
        { class: ['provider', `provider--${p.id}`], href: `/auth/${p.id}/start${query ? `?${query}` : ''}` },
        h('img', { class: 'provider__icon', src: PROVIDERS[p.id].icon, alt: '', width: 20, height: 20 }),
        h('span', { class: 'provider__text', text: t(PROVIDERS[p.id].labelKey) }),
      );
    }),
  );
}
