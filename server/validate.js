// Валидация входных данных (§3, §6). Ошибки — HttpError 400 с кодом <поле>_invalid и field.
import { HttpError } from './http.js';

export const MAX_AMOUNT = 100_000_000_000;
export const LANGS = ['ru', 'kk'];

// Уточнённые запасные тексты (интерфейс всё равно переводит ошибку по code).
export const ERR = {
  titleEmpty: 'Укажите название объекта',
  titleLong: 'Название — не больше 120 символов',
  descriptionEmpty: 'Заполните описание',
  descriptionLong: 'Описание — не больше 300 символов',
  nameEmpty: 'Укажите имя',
  nameLong: 'Имя — не больше 100 символов',
};

/** 400 с кодом `${code}` и полем field. */
export const invalid = (code, field, message) => new HttpError(400, code, { field, message });

/** Длина в символах (кодовых точках), а не в UTF-16. */
export function charLength(s) {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
}

/** Строка с trim; null/undefined → ''. Не строка → ошибка. */
function text(value, code, field) {
  if (value == null) return '';
  if (typeof value !== 'string') throw invalid(code, field);
  return value.trim();
}

export function amount(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_AMOUNT) throw invalid('amount_invalid', 'amount');
  return value;
}

export function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= daysInMonth;
}

export function date(value) {
  if (!isValidDate(value)) throw invalid('date_invalid', 'date');
  return value;
}

export function kind(value) {
  if (value !== 'income' && value !== 'expense') throw invalid('kind_invalid', 'kind');
  return value;
}

export function description(value) {
  const s = text(value, 'description_invalid', 'description');
  if (!s) throw invalid('description_invalid', 'description', ERR.descriptionEmpty);
  if (charLength(s) > 300) throw invalid('description_invalid', 'description', ERR.descriptionLong);
  return s;
}

export function title(value) {
  const s = text(value, 'title_invalid', 'title');
  if (!s) throw invalid('title_invalid', 'title', ERR.titleEmpty);
  if (charLength(s) > 120) throw invalid('title_invalid', 'title', ERR.titleLong);
  return s;
}

export function address(value) {
  const s = text(value, 'address_invalid', 'address');
  if (charLength(s) > 200) throw invalid('address_invalid', 'address');
  return s;
}

export function status(value) {
  if (value !== 'active' && value !== 'done') throw invalid('status_invalid', 'status');
  return value;
}

/** clientId: null или целое > 0; существование и роль проверяет вызывающий. */
export function clientIdShape(value) {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value < 1) throw invalid('client_invalid', 'clientId');
  return value;
}

export function name(value) {
  const s = text(value, 'name_invalid', 'name');
  if (!s) throw invalid('name_invalid', 'name', ERR.nameEmpty);
  if (charLength(s) > 100) throw invalid('name_invalid', 'name', ERR.nameLong);
  return s;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Почта: пусто/null → null; иначе нижний регистр. */
export function email(value) {
  if (value == null) return null;
  if (typeof value !== 'string') throw invalid('email_invalid', 'email');
  const s = value.trim().toLowerCase();
  if (!s) return null;
  if (s.length > 254 || !EMAIL_RE.test(s)) throw invalid('email_invalid', 'email');
  return s;
}

export function phone(value) {
  const s = text(value, 'phone_invalid', 'phone');
  if (charLength(s) > 30) throw invalid('phone_invalid', 'phone');
  return s;
}

/** Язык: 'ru' | 'kk'. */
export function lang(value) {
  if (!LANGS.includes(value)) throw invalid('lang_invalid', 'lang');
  return value;
}

/** Письма о записях: только boolean. */
export function notify(value) {
  if (typeof value !== 'boolean') throw invalid('notify_invalid', 'notify');
  return value;
}

/** Есть ли поле в теле запроса (для частичных PATCH). */
export function has(body, key) {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
}
