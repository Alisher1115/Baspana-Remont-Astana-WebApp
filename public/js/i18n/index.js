// Языки интерфейса (SPEC §10): ru (по умолчанию) и kk.
// t(key, params, lang?) — строка из словаря с подстановкой {name}.
// Значение-объект — формы множественного числа по Intl.PluralRules ({ one, few, many, other }).
import ru from './ru.js';
import kk from './kk.js';

export const LANGS = ['ru', 'kk'];
const DICTS = { ru, kk };

const STORAGE_KEY = 'baspana.lang';
// Язык выбран вручную до входа — после входа его нужно отправить на сервер.
const PICKED_KEY = 'baspana.langPicked';

let current = 'ru';
const listeners = new Set();
const pluralRules = new Map();

export function isLang(value) {
  return value === 'ru' || value === 'kk';
}

export function getLang() {
  return current;
}

/** Есть ли ключ в словаре (например, перевод errors.<code>). */
export function has(key) {
  return Object.prototype.hasOwnProperty.call(DICTS.ru, key);
}

function rulesFor(lang) {
  if (!pluralRules.has(lang)) pluralRules.set(lang, new Intl.PluralRules(lang));
  return pluralRules.get(lang);
}

export function t(key, params, lang) {
  const l = isLang(lang) ? lang : current;
  let value = DICTS[l][key];
  if (value === undefined) value = DICTS.ru[key];
  if (value === undefined) {
    console.warn(`i18n: нет ключа ${key}`);
    return key;
  }
  if (typeof value === 'object') {
    const count = Number(params && params.count) || 0;
    value = value[rulesFor(l).select(count)] ?? value.other;
  }
  if (!params) return value;
  return value.replace(/\{(\w+)\}/g, (whole, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
  );
}

function readStorage(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // приватный режим — язык просто не запомнится
  }
}

export function storedLang() {
  const value = readStorage(STORAGE_KEY);
  return isLang(value) ? value : null;
}

/** Начальный язык: user.lang → localStorage → navigator.language (kk…) → ru. */
export function detectLang(user) {
  if (user && isLang(user.lang)) return user.lang;
  const stored = storedLang();
  if (stored) return stored;
  const nav = (navigator.languages && navigator.languages[0]) || navigator.language || '';
  return String(nav).toLowerCase().startsWith('kk') ? 'kk' : 'ru';
}

function apply(lang) {
  current = lang;
  document.documentElement.lang = lang;
}

/** Без уведомления подписчиков — при запуске, до первой отрисовки. */
export function initLang(user) {
  apply(detectLang(user));
  return current;
}

/** Сменить язык: запомнить, обновить <html lang>, перерисовать подписчиков. */
export function setLang(lang, { persist = true } = {}) {
  if (!isLang(lang)) return;
  if (persist) writeStorage(STORAGE_KEY, lang);
  if (lang === current) return;
  apply(lang);
  for (const fn of [...listeners]) {
    try {
      fn(lang);
    } catch (err) {
      console.error(err);
    }
  }
}

/** Подписка на смену языка. Возвращает функцию отписки. */
export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function markLangPicked(picked) {
  writeStorage(PICKED_KEY, picked ? '1' : null);
}

export function isLangPicked() {
  return readStorage(PICKED_KEY) === '1';
}
