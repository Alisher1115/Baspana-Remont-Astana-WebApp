// Короткие уведомления в области aria-live="polite".
// Пока открыт модальный <dialog>, всё вне его инертно и скрыто от экранного диктора,
// поэтому тост показывается в собственной области верхнего диалога (см. dialog.js).
import { h } from '../dom.js';

const MAX_VISIBLE = 3;

function region() {
  const open = document.querySelectorAll('dialog[open]');
  const top = open.length ? open[open.length - 1] : null;
  const inDialog = top ? top.querySelector(':scope > .toasts') : null;
  return inDialog || document.getElementById('toasts');
}

/** toast('Доход добавлен') или toast(текст ошибки, { variant: 'error' }) */
export function toast(message, { variant = 'success' } = {}) {
  const target = region();
  if (!target) return;
  const item = h('div', { class: ['toast', `toast--${variant}`], text: message });
  target.append(item);
  while (target.children.length > MAX_VISIBLE) target.firstElementChild.remove();
  const ttl = variant === 'error' ? 7000 : 4000;
  setTimeout(() => item.remove(), ttl);
}
