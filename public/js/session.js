// Текущий пользователь (User из SPEC §6) или null.
import { get, patch } from './api.js';
import { isLangPicked, markLangPicked, storedLang, setLang } from './i18n/index.js';

let user = null;

export function getUser() {
  return user;
}

export function setUser(next) {
  user = next || null;
}

export function isAdmin() {
  return Boolean(user && user.role === 'admin');
}

/** Проверка сессии при старте: 401 — просто «не вошёл», без редиректа. */
export async function loadSession() {
  try {
    const data = await get('/api/auth/me', { redirectOn401: false });
    user = data && data.user ? data.user : null;
  } catch (err) {
    if (err && err.status === 401) user = null;
    else throw err;
  }
  return user;
}

/**
 * Сразу после входа: если язык выбрали на экране входа/приглашения (до входа),
 * сохраняем его в профиль — письма и PDF пойдут на нём. Иначе действует user.lang (SPEC §10).
 * Затем включаем язык пользователя в интерфейсе.
 */
export async function applyUserLanguage() {
  if (!user) return;
  const picked = isLangPicked() ? storedLang() : null;
  let lang = user.lang;
  if (picked && picked !== user.lang) {
    try {
      const data = await patch('/api/auth/me', { lang: picked });
      if (data && data.user) user = data.user;
      lang = user.lang;
    } catch {
      lang = picked; // сервер недоступен — показываем выбранный язык, профиль не меняем
    }
  }
  markLangPicked(false);
  setLang(lang);
}
