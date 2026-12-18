// Клиентский слой API (SPEC §13 «Клиентский слой API»).
// Переходы на /auth/* и скачивание PDF — обычной навигацией, не через fetch.
import { t, has } from './i18n/index.js';

export class ApiError extends Error {
  /** status 0 — нет связи с сервером. code — код из SPEC §6 (или клиентский: network). */
  constructor({ status, code, field = null, serverMessage = '' }) {
    super('');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.field = field;
    this.serverMessage = serverMessage;
    this.message = errorText(this);
  }

  get isNetwork() {
    return this.status === 0;
  }
}

/**
 * Текст ошибки на текущем языке: перевод errors.<code>, иначе текст сервера, иначе общий.
 * Вызывается при показе, поэтому после смены языка текст тоже новый.
 */
export function errorText(err) {
  if (!err) return t('errors.internal');
  const code = typeof err.code === 'string' ? err.code : '';
  if (code && has(`errors.${code}`)) return t(`errors.${code}`);
  if (err.serverMessage) return err.serverMessage;
  return t('errors.internal');
}

export function isAbort(err) {
  return Boolean(err) && err.name === 'AbortError';
}

let unauthorizedHandler = null;

/** app.js регистрирует реакцию на 401: переход на /login?next=… */
export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

/**
 * request('/api/objects', { method: 'POST', body: {...}, signal })
 * body — объект (JSON) или Blob (фото: Content-Type image/jpeg).
 * Успех → разобранный JSON (или null для 204). Ошибка → ApiError.
 * redirectOn401: false — не уводить на /login (проверка сессии при старте, приглашение).
 */
export async function request(path, { method = 'GET', body, signal, redirectOn401 = true } = {}) {
  const headers = { 'X-Requested-With': 'fetch', Accept: 'application/json' };
  const init = { method, headers, credentials: 'same-origin', signal, cache: 'no-store' };
  if (body instanceof Blob) {
    headers['Content-Type'] = 'image/jpeg';
    init.body = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  let text = '';
  try {
    res = await fetch(path, init);
    if (res.status !== 204) text = await res.text();
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new ApiError({ status: 0, code: 'network' });
  }

  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (res.ok) return data;

  const error = new ApiError({
    status: res.status,
    code: data && typeof data.code === 'string' ? data.code : res.status === 401 ? 'unauthorized' : 'internal',
    field: data && typeof data.field === 'string' ? data.field : null,
    serverMessage: data && typeof data.error === 'string' ? data.error : '',
  });
  if (res.status === 401 && redirectOn401 && unauthorizedHandler) unauthorizedHandler(error);
  throw error;
}

export const get = (path, opts) => request(path, { ...opts, method: 'GET' });
export const post = (path, body, opts) => request(path, { ...opts, method: 'POST', body: body ?? undefined });
export const patch = (path, body, opts) => request(path, { ...opts, method: 'PATCH', body });
export const del = (path, opts) => request(path, { ...opts, method: 'DELETE' });

/** Загрузка сжатого фото чека: сырые байты JPEG (SPEC §7). */
export const uploadPhoto = (entryId, blob, opts) =>
  request(`/api/entries/${encodeURIComponent(entryId)}/attachments`, { ...opts, method: 'POST', body: blob });

/** Ссылка на PDF-отчёт (скачивается обычной ссылкой с download). */
export function reportUrl(objectId, { lang, photos }) {
  const params = new URLSearchParams({ lang, photos: photos ? '1' : '0' });
  return `/api/objects/${encodeURIComponent(objectId)}/report.pdf?${params}`;
}
