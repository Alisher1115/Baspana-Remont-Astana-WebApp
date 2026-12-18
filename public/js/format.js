// Деньги и даты (SPEC §3). Только целые тенге; даты — «день по календарю», одинаково для ru и kk.
import { MAX_AMOUNT } from './config.js';

export const NBSP = ' ';
export const MINUS = '−';
export const TENGE = '₸';

/** Расставляет обычные пробелы между разрядами строки из цифр: «2500000» → «2 500 000». */
export function groupDigits(digits) {
  return String(digits).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** 2500000 → «2 500 000» (разряды через неразрывный пробел, без знака). */
export function formatNumber(value) {
  const n = Math.abs(Math.trunc(Number(value) || 0));
  return groupDigits(String(n)).replace(/ /g, NBSP);
}

/** 2500000 → «2 500 000 ₸», −300000 → «−300 000 ₸» (минус U+2212). */
export function formatMoney(value) {
  const n = Math.trunc(Number(value) || 0);
  const text = `${formatNumber(n)}${NBSP}${TENGE}`;
  return n < 0 ? `${MINUS}${text}` : text;
}

// Обычный пробел, U+00A0 и U+202F — пользователь может вставить сумму из банковского приложения.
const SPACES = /[   ]/g;

/**
 * Разбор суммы из поля ввода. Принимает «2500000» и «2 500 000».
 * Возвращает { value } или { error: код } — код переводится как errors.<код>.
 */
export function parseAmount(raw) {
  const compact = String(raw ?? '').replace(SPACES, '');
  if (compact === '') return { error: 'amount_required' };
  if (/[.,]/.test(compact)) return { error: 'amount_decimal' };
  if (!/^\d{1,12}$/.test(compact)) return { error: 'amount_invalid' };
  const value = Number(compact);
  if (!Number.isSafeInteger(value) || value <= 0) return { error: 'amount_invalid' };
  if (value > MAX_AMOUNT) return { error: 'amount_too_big' };
  return { value };
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/** Сегодняшняя ЛОКАЛЬНАЯ дата устройства в формате YYYY-MM-DD (не toISOString — он в UTC). */
export function todayLocal(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** «2026-12-18» → «18.12.2026». Строку разбираем сами, без Date, чтобы не сдвигал часовой пояс. */
export function formatDate(iso) {
  const m = ISO_DATE.exec(String(iso ?? ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

/** Реальная календарная дата YYYY-MM-DD, год 2000–2100. */
export function isValidDate(iso) {
  const m = ISO_DATE.exec(String(iso ?? ''));
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** ISO-метка времени UTC → локальная дата «18.12.2026». */
export function formatTimestamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** ISO-метка → миллисекунды (NaN, если не разобрать). */
export function timeOf(iso) {
  return iso ? Date.parse(iso) : Number.NaN;
}

/** Нормализация строки для поиска: регистр и «ё» → «е». */
export function searchKey(text) {
  return String(text ?? '')
    .toLocaleLowerCase()
    .replace(/ё/g, 'е');
}

/** Безопасный внутренний путь для ?next= (как на сервере, SPEC §5.1). */
export function safeNextPath(value) {
  if (typeof value !== 'string' || value === '') return null;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(value)) return null;
  return value;
}
