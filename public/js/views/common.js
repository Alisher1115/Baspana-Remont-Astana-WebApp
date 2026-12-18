// Общее для экранов: заголовок вкладки, перерисовка при смене языка, возврат фокуса.
import { preserveFocus } from '../dom.js';
import { t, onLangChange } from '../i18n/index.js';

/** <title>: «Объекты — Baspana Remont Astana». page = null → просто название компании. */
export function setTitle(page) {
  document.title = page ? t('title.page', { page }) : t('app.name');
}

/** Перерисовать экран при смене языка (данные не перечитываются). */
export function redrawOnLangChange(ctx, draw) {
  ctx.onCleanup(
    onLangChange(() => {
      if (ctx.isActive()) preserveFocus(draw);
    }),
  );
}

/**
 * Функция для returnFocus диалогов: элемент мог перерисоваться, поэтому ищем его
 * по data-focus-key в момент закрытия. Ключи перебираются по порядку.
 */
export function focusTarget(...keys) {
  return () => {
    for (const key of keys) {
      if (!key) continue;
      const el = document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`);
      if (el && el.getClientRects().length > 0) return el; // видимый (в т. ч. position: fixed)
    }
    return document.getElementById('app');
  };
}
