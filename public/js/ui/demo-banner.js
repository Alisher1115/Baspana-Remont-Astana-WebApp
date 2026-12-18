// Полоса «Демо-версия…» над шапкой — только в демо (DEMO в config.js), на всех экранах.
// Стоит в потоке страницы, не закреплена: не закрывает содержимое и нижнюю панель «Доход»/«Расход».
import { h, mount } from '../dom.js';
import { t } from '../i18n/index.js';

const BANNER_ID = 'demo-banner';

/** Рисует полосу (или обновляет текст на текущем языке). Вставляется перед шапкой #site-header. */
export function renderDemoBanner() {
  let banner = document.getElementById(BANNER_ID);
  if (!banner) {
    banner = h('div', { class: 'demo-banner', id: BANNER_ID, role: 'note' });
    const header = document.getElementById('site-header');
    if (header && header.parentNode) header.parentNode.insertBefore(banner, header);
    else document.body.prepend(banner);
  }
  mount(
    banner,
    h(
      'p',
      { class: 'demo-banner__text' },
      h('strong', { class: 'demo-banner__title', text: t('demo.title') }),
      ' ',
      t('demo.text'),
    ),
  );
  return banner;
}
