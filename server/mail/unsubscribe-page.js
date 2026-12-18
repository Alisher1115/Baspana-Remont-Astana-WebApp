// HTML-страница отписки от писем (§8.2). Под CSP сайта: без inline <script>, <style>, style=, on*.
// Стили — /css/notify.css (цвета и шрифты логотипа, как в кабинете). GET ничего не меняет:
// кнопка отправляет POST /notify/off с токеном.
import { t, normalizeLang } from '../i18n/index.js';
import { escapeHtml } from './digest.js';

const STATES = new Set(['confirm', 'done', 'invalid']);

/**
 * renderUnsubscribePage({ lang, state: 'confirm' | 'done' | 'invalid', token, publicUrl }) → строка HTML.
 */
export function renderUnsubscribePage({ lang, state, token, publicUrl } = {}) {
  const L = normalizeLang(lang);
  const s = STATES.has(state) ? state : 'invalid';
  const base = /^https?:\/\//i.test(String(publicUrl ?? '')) ? String(publicUrl).replace(/\/+$/, '') : '';
  const settingsUrl = `${base}/settings`;
  const e = escapeHtml;

  let body;
  if (s === 'confirm') {
    body = [
      `<h1 class="notify__title">${e(t(L, 'notify.confirm.title'))}</h1>`,
      `<p class="notify__text">${e(t(L, 'notify.confirm.text'))}</p>`,
      '<form class="notify__form" method="post" action="/notify/off">',
      `<input type="hidden" name="t" value="${e(token ?? '')}">`,
      `<button class="notify__button" type="submit">${e(t(L, 'notify.confirm.button'))}</button>`,
      '</form>',
      `<p class="notify__secondary"><a class="notify__link" href="${e(settingsUrl)}">${e(t(L, 'notify.open'))}</a></p>`,
    ];
  } else {
    const key = s === 'done' ? 'done' : 'invalid';
    body = [
      `<h1 class="notify__title">${e(t(L, `notify.${key}.title`))}</h1>`,
      `<p class="notify__text">${e(t(L, `notify.${key}.text`))}</p>`,
      `<p class="notify__secondary"><a class="notify__button notify__button--link" href="${e(settingsUrl)}">${e(t(L, 'notify.open'))}</a></p>`,
    ];
  }

  return [
    '<!DOCTYPE html>',
    `<html lang="${L}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    '<meta name="referrer" content="no-referrer">',
    '<meta name="theme-color" content="#7A1C25">',
    `<title>${e(t(L, 'notify.pageTitle'))}</title>`,
    '<link rel="icon" type="image/png" sizes="32x32" href="/img/favicon-32.png">',
    '<link rel="preconnect" href="https://fonts.googleapis.com">',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400..800&amp;display=swap">',
    '<link rel="stylesheet" href="/css/notify.css">',
    '</head>',
    '<body class="notify-page">',
    `<main class="notify" data-state="${s}">`,
    `<img class="notify__logo" src="/img/logo-dark.webp" width="720" height="621" alt="${e(t(L, 'notify.logoAlt'))}">`,
    '<div class="notify__ornament" aria-hidden="true"></div>',
    ...body,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
