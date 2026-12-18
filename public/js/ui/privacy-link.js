// Ссылка на политику конфиденциальности (/privacy, SPEC §5.7): строка «Входя, вы соглашаетесь…»
// под кнопкой входа и в приглашении, отдельная ссылка в настройках. Страницу отдаёт сервер
// (router.js не перехватывает /privacy). В демо страницы нет — ссылка не показывается.
import { h } from '../dom.js';
import { DEMO } from '../config.js';
import { t, getLang } from '../i18n/index.js';

export const PRIVACY_PATH = '/privacy';

/** Адрес политики на языке lang: русский — /privacy, казахский — /privacy?lang=kk. */
export function privacyHref(lang) {
  return lang === 'kk' ? `${PRIVACY_PATH}?lang=kk` : PRIVACY_PATH;
}

/** Текст с одним «{link}» → [до ссылки, после ссылки]. Без «{link}» — ссылка в конце. */
export function splitAtLink(text) {
  const s = String(text ?? '');
  const at = s.indexOf('{link}');
  if (at === -1) return [s.endsWith(' ') || !s ? s : `${s} `, ''];
  return [s.slice(0, at), s.slice(at + '{link}'.length)];
}

function link(text) {
  return h('a', { class: 'privacy-note__link', href: privacyHref(getLang()), text });
}

/** «Входя, вы соглашаетесь с обработкой персональных данных по политике конфиденциальности.» */
export function privacyConsent() {
  if (DEMO) return null;
  const [before, after] = splitAtLink(t('login.privacy'));
  return h('p', { class: 'privacy-note' }, before, link(t('login.privacyLink')), after);
}

/** Отдельная ссылка «Политика конфиденциальности» (настройки). className — дополнительный класс. */
export function privacyLink(className) {
  if (DEMO) return null;
  return h('p', { class: ['privacy-note', 'privacy-note--standalone', className] }, link(t('settings.privacy')));
}
