// Серверные переводы и форматирование денег и дат (§3, §10).
import ru from './ru.js';
import kk from './kk.js';

export const LANGS = Object.freeze(['ru', 'kk']);
const DICTS = { ru, kk };

const NBSP = '\u00A0';
const MINUS = '\u2212';
const TENGE = '\u20B8';

/** 'ru' | 'kk'; всё остальное → 'ru'. */
export function normalizeLang(lang) {
  return lang === 'kk' ? 'kk' : 'ru';
}

/**
 * Перевод по ключу с подстановкой {name}. Нет ключа в языке → русский, нет и там → сам ключ.
 * Неизвестный плейсхолдер остаётся как есть.
 */
export function t(lang, key, params = {}) {
  const dict = DICTS[normalizeLang(lang)];
  let s = Object.hasOwn(dict, key) ? dict[key] : Object.hasOwn(ru, key) ? ru[key] : key;
  if (params && typeof s === 'string' && s.includes('{')) {
    s = s.replace(/\{(\w+)\}/g, (m, name) =>
      Object.hasOwn(params, name) && params[name] != null ? String(params[name]) : m,
    );
  }
  return s;
}

/** Группировка разрядов неразрывным пробелом: 2500000 → '2 500 000'. */
export function groupDigits(n) {
  const v = Math.trunc(Math.abs(Number(n) || 0));
  const digits = Number.isSafeInteger(v) ? String(v) : BigInt(Math.round(v)).toString();
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
}

/** Сумма: 2500000 → «2 500 000 ₸» (разряды и знак тенге отделены U+00A0); отрицательная — с минусом U+2212. Только целые тенге. */
export function formatMoney(n) {
  let v = Number(n);
  if (!Number.isFinite(v)) v = 0;
  v = Math.round(v);
  const sign = v < 0 ? MINUS : '';
  return `${sign}${groupDigits(v)}${NBSP}${TENGE}`;
}

/** '2026-12-18' (или ISO-метка '2026-12-18T…') → '18.12.2026'. Непонятное значение — как есть. */
export function formatDate(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate ?? ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(isoDate ?? '');
}
