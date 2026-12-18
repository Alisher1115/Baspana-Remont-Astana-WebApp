// Переключатель «Рус / Қаз» (SPEC §10): кнопки с aria-pressed.
// Язык запоминается в localStorage; у вошедшего — ещё и PATCH /api/auth/me {lang}.
import { h } from '../dom.js';
import { patch, errorText } from '../api.js';
import { getUser, setUser } from '../session.js';
import { t, getLang, setLang, LANGS, markLangPicked } from '../i18n/index.js';
import { toast } from './toast.js';

/**
 * Сменить язык интерфейса. Экран перерисовывается подписчиками onLangChange.
 * Возвращает true, если язык сохранён (или пользователь не вошёл).
 */
export async function changeLanguage(lang) {
  if (!LANGS.includes(lang)) return false;
  const user = getUser();
  if (lang !== getLang()) setLang(lang);
  if (!user) {
    // Выбор до входа отправим на сервер сразу после входа (app.js).
    markLangPicked(true);
    return true;
  }
  if (user.lang === lang) return true;
  try {
    const data = await patch('/api/auth/me', { lang });
    if (data && data.user) setUser(data.user);
    markLangPicked(false);
    return true;
  } catch (err) {
    toast(`${t('lang.saveFailed')} ${errorText(err)}`, { variant: 'error' });
    return false;
  }
}

/** place — уникальная часть ключа фокуса (header, auth, settings). */
export function langSwitch({ place, className, onChanged } = {}) {
  const current = getLang();
  return h(
    'div',
    { class: ['lang-switch', className], role: 'group', 'aria-label': t('lang.switch') },
    LANGS.map((lang) =>
      h('button', {
        class: 'lang-switch__btn',
        type: 'button',
        lang,
        'aria-pressed': lang === current ? 'true' : 'false',
        dataset: { focusKey: `lang-${place}-${lang}` },
        text: t(`lang.${lang}`),
        on: {
          click: async () => {
            if (lang === getLang()) return;
            const ok = await changeLanguage(lang);
            if (onChanged) onChanged(ok);
          },
        },
      }),
    ),
  );
}
