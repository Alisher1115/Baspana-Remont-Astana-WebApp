// Состояния экрана: загрузка, ошибка с «Повторить», пусто, не найдено.
import { h } from '../dom.js';
import { errorText } from '../api.js';
import { t } from '../i18n/index.js';

/** Спокойный текст «Загрузка…». Появляется через 300 мс, чтобы не мигать на быстрых ответах. */
export function loading() {
  const el = h('p', { class: 'state state--loading', role: 'status' });
  // если экран уже сменился, таймер просто впишет текст в отсоединённый элемент
  setTimeout(() => {
    el.textContent = t('common.loading');
  }, 300);
  return el;
}

/** Ошибка загрузки. Сеть — текст из ТЗ; иначе — перевод кода. */
export function loadError(err, onRetry) {
  const message = !err || err.isNetwork ? t('state.loadError') : errorText(err);
  return h(
    'div',
    { class: 'state state--error', role: 'alert' },
    h('p', { class: 'state__text', text: message }),
    onRetry
      ? h('button', { class: 'btn btn--secondary', type: 'button', text: t('common.retry'), on: { click: onRetry } })
      : null,
  );
}

/**
 * Пустое состояние: мотив орнамента қошқар мүйіз из логотипа между двойными золотыми линиями
 * (украшение, скрыто от экранного диктора), заголовок, текст, действие — по центру.
 */
export function emptyWithLogo({ title, text, action, headingLevel = 'h1' }) {
  return h(
    'div',
    { class: 'empty' },
    h(
      'div',
      { class: 'empty__ornament', 'aria-hidden': 'true' },
      h('img', {
        class: 'empty__motif',
        src: '/img/ornament-motif-gold.webp',
        alt: '',
        width: 214,
        height: 180,
        decoding: 'async',
      }),
    ),
    title ? h(headingLevel, { class: 'empty__title', text: title }) : null,
    text ? h('p', { class: 'empty__text', text }) : null,
    action || null,
  );
}

export function notFoundBlock({ title = t('notFound.title'), text = t('notFound.text'), linkText, href = '/' } = {}) {
  return h(
    'section',
    { class: 'page' },
    emptyWithLogo({
      title,
      text,
      action: h('a', { class: 'btn btn--secondary', href, text: linkText || t('common.toHome') }),
    }),
  );
}
