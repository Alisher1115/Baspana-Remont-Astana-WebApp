// Модальные окна на <dialog> + showModal(). На телефоне — нижняя шторка, на десктопе — по центру.
// Каждый вызов создаёт новый элемент: состояние формы между открытиями не переносится.
import { h, icon, uid } from '../dom.js';
import { t } from '../i18n/index.js';

const openDialogs = new Set();

/**
 * const dlg = createDialog({ title, form: true, onSubmit });
 * dlg.body.append(...); dlg.foot.append(...); dlg.open({ focus, returnFocus });
 * variant: null (форма) | 'viewer' (просмотр фото на весь экран телефона).
 */
export function createDialog({ title, variant = null, form = false, onSubmit = null } = {}) {
  const titleId = uid('dialog-title');
  const titleEl = h('h2', { class: 'dialog__title', id: titleId, text: title });
  const closeBtn = h(
    'button',
    { class: 'btn btn--icon dialog__close', type: 'button', 'aria-label': t('common.close') },
    icon('close'),
  );
  const head = h('div', { class: 'dialog__head' }, titleEl, closeBtn);
  const body = h('div', { class: 'dialog__body' });
  const foot = h('div', { class: 'dialog__foot' });
  const frame = h(form ? 'form' : 'div', { class: 'dialog__frame', noValidate: form || null }, head, body, foot);
  // Своя область тостов: вне модального окна всё инертно (toast.js).
  const toasts = h('div', { class: 'toasts', 'aria-live': 'polite', 'aria-relevant': 'additions' });
  const el = h(
    'dialog',
    { class: ['dialog', variant && `dialog--${variant}`], 'aria-labelledby': titleId },
    frame,
    toasts,
  );

  const closeHandlers = [];
  let returnFocus = null;
  let detachViewport = null;
  let busy = false;

  if (form && onSubmit) {
    frame.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!busy) onSubmit(event);
    });
  }

  // Esc закрывает, но не во время сохранения.
  el.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  closeBtn.addEventListener('click', () => {
    if (!busy) api.close();
  });

  el.addEventListener('close', () => {
    openDialogs.delete(api);
    if (detachViewport) detachViewport();
    el.remove();
    if (openDialogs.size === 0) document.documentElement.classList.remove('is-modal-open');
    for (const fn of closeHandlers) {
      try {
        fn();
      } catch (err) {
        console.error(err);
      }
    }
    const target = typeof returnFocus === 'function' ? returnFocus() : returnFocus;
    if (target && target.isConnected && typeof target.focus === 'function') target.focus();
  });

  const api = {
    el,
    frame,
    head,
    body,
    foot,
    titleEl,
    setTitle(text) {
      titleEl.textContent = text;
    },
    /** Во время сохранения: Esc и крестик не закрывают окно. */
    setBusy(flag) {
      busy = Boolean(flag);
      closeBtn.disabled = busy;
      el.classList.toggle('is-busy', busy);
      el.setAttribute('aria-busy', busy ? 'true' : 'false');
    },
    get busy() {
      return busy;
    },
    onClose(fn) {
      closeHandlers.push(fn);
    },
    get isOpen() {
      return el.open;
    },
    /** focus — элемент для фокуса; returnFocus — элемент или функция, вызываемая при закрытии. */
    open({ focus, returnFocus: back } = {}) {
      returnFocus = back || document.activeElement;
      document.body.append(el);
      el.showModal();
      openDialogs.add(api);
      document.documentElement.classList.add('is-modal-open');
      detachViewport = variant === 'viewer' ? null : followVisualViewport(el);
      const target = focus || body.querySelector('input, select, textarea, button') || closeBtn;
      if (target) target.focus();
    },
    close() {
      if (el.open) el.close();
    },
  };
  return api;
}

/** Закрыть всё при смене экрана (без возврата фокуса на исчезнувшие кнопки). */
export function closeAllDialogs() {
  for (const dlg of [...openDialogs]) dlg.close();
}

// На iOS клавиатура перекрывает fixed-шторку: поднимаем её над клавиатурой.
function followVisualViewport(el) {
  const vv = window.visualViewport;
  if (!vv) return null;
  const sheetQuery = window.matchMedia('(max-width: 639.98px)');
  const update = () => {
    if (!sheetQuery.matches) {
      el.style.removeProperty('bottom');
      el.style.removeProperty('max-height');
      return;
    }
    const keyboard = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    if (keyboard > 0) {
      el.style.bottom = `${keyboard}px`;
      // Как max-height шторки в styles.css, но от видимой высоты: верх шторки (заголовок и «×»)
      // не уходит под верхнюю панель приложения Claude на iPhone (safe-area-inset-top).
      // Без поддержки min()/env() браузер не примет второе значение — останется первое.
      const sheet = Math.round(vv.height * 0.9);
      el.style.maxHeight = `${sheet}px`;
      el.style.maxHeight = `min(${sheet}px, calc(${Math.round(vv.height)}px - env(safe-area-inset-top, 0px) - 8px))`;
    } else {
      el.style.removeProperty('bottom');
      el.style.removeProperty('max-height');
    }
  };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  update();
  return () => {
    vv.removeEventListener('resize', update);
    vv.removeEventListener('scroll', update);
  };
}
