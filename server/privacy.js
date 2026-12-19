// Публичная страница «Политика конфиденциальности» (/privacy, §5.7): без входа, HTML целиком с сервера,
// без JS — её читает и проверка Google перед публикацией OAuth-приложения («In production»).
// Под CSP сайта: без inline <script>, <style>, style=, on*. Стили — /css/styles.css (§13).
// Тексты — server/i18n (ключи privacy.*); все подставляемые значения экранируются.
import { t, normalizeLang } from './i18n/index.js';
import { sendHtml, sendText } from './http.js';

export const PRIVACY_PATH = '/privacy';
/** Дата редакции политики. Меняется вместе с текстом политики. */
export const PRIVACY_EFFECTIVE_DATE = '19.12.2026';
export const DEFAULT_PRIVACY_OPERATOR = 'Baspana Remont Astana';

const GOOGLE_PRIVACY_URL = 'https://policies.google.com/privacy';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Своя копия экранирования (как в mail/digest.js), чтобы не загружать модули писем ради этой страницы. */
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Путь страницы на языке lang: русский — без параметра, казахский — ?lang=kk. */
export function privacyHref(lang) {
  return normalizeLang(lang) === 'kk' ? `${PRIVACY_PATH}?lang=kk` : PRIVACY_PATH;
}

/** Имя сайта для текста: хост из PUBLIC_URL (без схемы), иначе сам адрес. */
function siteName(publicUrl) {
  try {
    return new URL(String(publicUrl)).host || String(publicUrl ?? '');
  } catch {
    return String(publicUrl ?? '');
  }
}

/**
 * Почта для обращений: только PRIVACY_CONTACT_EMAIL, иначе null. Почту из базы (например, владельца) не берём:
 * это адрес входа через Google, и без явного решения он не должен появляться на открытой странице.
 */
export function resolvePrivacyEmail(configured) {
  const given = typeof configured === 'string' ? configured.trim() : '';
  return given || null;
}

/**
 * renderPrivacyPage({ lang, operator, email, site }) → строка HTML.
 * operator — PRIVACY_OPERATOR (пусто → «Baspana Remont Astana»); email — почта для обращений или null
 * (тогда строки с почтой нет, а в «Ваших правах» — другой способ связи); site — имя сайта для текста.
 */
export function renderPrivacyPage({ lang, operator, email, site } = {}) {
  const L = normalizeLang(lang);
  const e = escapeHtml;
  const text = (key, params) => e(t(L, key, params));
  // Шаблон перевода экранируется целиком, затем {name} заменяется готовой (уже экранированной) разметкой.
  const withHtml = (key, parts) =>
    e(t(L, key)).replace(/\{(\w+)\}/g, (m, name) => (Object.hasOwn(parts, name) ? parts[name] : m));

  const operatorName = String(operator ?? '').trim() || DEFAULT_PRIVACY_OPERATOR;
  const contact = String(email ?? '').trim();
  const emailHtml = !contact
    ? null
    : EMAIL_RE.test(contact)
      ? `<a class="policy__link" href="mailto:${e(contact)}">${e(contact)}</a>`
      : e(contact);

  const p = (inner, cls = 'policy__text') => `<p class="${cls}">${inner}</p>`;
  const list = (keys) =>
    ['<ul class="policy__list">', ...keys.map((k) => `<li class="policy__item">${text(k)}</li>`), '</ul>'].join('\n');
  let sectionNo = 0;
  const section = (titleKey, ...blocks) => {
    sectionNo += 1;
    const id = `policy-${sectionNo}`;
    return [
      `<section class="policy__section" aria-labelledby="${id}">`,
      `<h2 class="policy__title" id="${id}">${text(titleKey)}</h2>`,
      ...blocks.filter(Boolean),
      '</section>',
    ].join('\n');
  };

  const sections = [
    section(
      'privacy.operator.title',
      p(withHtml('privacy.operator.text', { operator: `<strong>${e(operatorName)}</strong>` })),
      emailHtml ? p(withHtml('privacy.operator.email', { email: emailHtml })) : null,
    ),
    section('privacy.subjects.title', p(text('privacy.subjects.text'))),
    section(
      'privacy.data.title',
      list([
        'privacy.data.contacts',
        'privacy.data.google',
        'privacy.data.login',
        'privacy.data.objects',
        'privacy.data.entries',
        'privacy.data.settings',
        'privacy.data.tech',
      ]),
    ),
    section(
      'privacy.purposes.title',
      list([
        'privacy.purposes.accounting',
        'privacy.purposes.show',
        'privacy.purposes.mail',
        'privacy.purposes.contact',
        'privacy.purposes.security',
      ]),
    ),
    section('privacy.basis.title', p(text('privacy.basis.text'))),
    section('privacy.storage.title', p(text('privacy.storage.text'))),
    section('privacy.link.title', p(text('privacy.link.text'))),
    section(
      'privacy.google.title',
      p(
        withHtml('privacy.google.text', {
          policy: `<a class="policy__link" href="${GOOGLE_PRIVACY_URL}">${text('privacy.google.policyLink')}</a>`,
        }),
      ),
      p(text('privacy.google.fonts')),
    ),
    section('privacy.cookies.title', p(text('privacy.cookies.text'))),
    section(
      'privacy.sharing.title',
      p(text('privacy.sharing.text')),
      list(['privacy.sharing.hosting', 'privacy.sharing.google', 'privacy.sharing.whatsapp', 'privacy.sharing.mail']),
      p(text('privacy.sharing.abroad')),
      p(text('privacy.sharing.law')),
    ),
    section(
      'privacy.retention.title',
      list([
        'privacy.retention.active',
        'privacy.retention.deleted',
        'privacy.retention.mail',
        'privacy.retention.logs',
        'privacy.retention.cookie',
      ]),
    ),
    section(
      'privacy.rights.title',
      p(text('privacy.rights.intro')),
      list([
        'privacy.rights.access',
        'privacy.rights.fix',
        'privacy.rights.delete',
        'privacy.rights.withdraw',
        'privacy.rights.complain',
      ]),
      p(emailHtml ? withHtml('privacy.rights.how', { email: emailHtml }) : text('privacy.rights.howNoEmail')),
      p(text('privacy.rights.unsubscribe')),
    ),
    section('privacy.changes.title', p(text('privacy.changes.text'))),
  ];

  // «Рус / Қаз» — обычные ссылки (страница без JS); текущий язык — aria-current="page".
  const langLink = (code) =>
    `<a class="lang-switch__btn" href="${privacyHref(code)}" lang="${code}" hreflang="${code}"` +
    `${code === L ? ' aria-current="page"' : ''}>${text(`privacy.lang.${code}`)}</a>`;

  return [
    '<!DOCTYPE html>',
    `<html lang="${L}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<meta name="theme-color" content="#7A1C25">',
    '<meta name="color-scheme" content="light">',
    `<title>${text('privacy.pageTitle')}</title>`,
    '<link rel="icon" type="image/png" sizes="32x32" href="/img/favicon-32.png">',
    '<link rel="icon" type="image/png" sizes="48x48" href="/img/favicon-48.png">',
    '<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">',
    '<link rel="preconnect" href="https://fonts.googleapis.com">',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400..800&amp;display=swap">',
    '<link rel="stylesheet" href="/css/styles.css">',
    '</head>',
    '<body>',
    '<header class="site-header">',
    '<div class="site-header__inner">',
    `<a class="skip-link" href="#policy">${text('privacy.skip')}</a>`,
    `<a class="brand" href="/" aria-label="${text('privacy.home')}">`,
    '<img class="brand__mark" src="/img/mark-dark.webp" alt="" width="183" height="144">',
    '<img class="brand__wordmark" src="/img/wordmark-dark.webp" alt="" width="506" height="120">',
    '</a>',
    '<div class="site-header__tools">',
    `<nav class="lang-switch" aria-label="${text('privacy.langSwitch')}">${langLink('ru')}${langLink('kk')}</nav>`,
    '</div>',
    '</div>',
    '</header>',
    '<main class="app" id="policy" tabindex="-1">',
    '<article class="policy">',
    `<h1 class="page-title">${text('privacy.title')}</h1>`,
    p(text('privacy.date', { date: PRIVACY_EFFECTIVE_DATE }), 'policy__date'),
    p(withHtml('privacy.intro', { site: e(site || '') }), 'policy__intro'),
    ...sections,
    p(`<a class="policy__link policy__link--standalone" href="/">${text('privacy.open')}</a>`, 'policy__foot'),
    '</article>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/**
 * Обработчик /privacy (§5.7). ctx: { publicUrl, operator?, contactEmail? }.
 * GET/HEAD → 200 HTML (язык: ?lang=kk — казахский, иначе русский); прочие методы → 405.
 */
export function createPrivacyHandler({ publicUrl, operator, contactEmail }) {
  const site = siteName(publicUrl);
  const email = resolvePrivacyEmail(contactEmail);
  return function handlePrivacy(req, res, query) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(req, res, 405, 'Метод не поддерживается', { Allow: 'GET, HEAD', 'Cache-Control': 'no-cache' });
      return;
    }
    const lang = query.get('lang') === 'kk' ? 'kk' : 'ru';
    const html = renderPrivacyPage({ lang, operator, email, site });
    sendHtml(req, res, 200, html, { 'Cache-Control': 'no-cache', 'Content-Language': lang });
  };
}
