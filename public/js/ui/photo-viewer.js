// Просмотр фото чеков (SPEC §13): <dialog>, фото по ширине экрана, подпись,
// «Предыдущее»/«Следующее», стрелки клавиатуры, свайп на телефоне, Esc.
import { h } from '../dom.js';
import { formatDate, formatMoney } from '../format.js';
import { t } from '../i18n/index.js';
import { createDialog } from './dialog.js';

const SWIPE_MIN = 48;

/** entry — Entry из API (attachments: Attachment[]); index — с какого фото начать. */
export function openPhotoViewer({ entry, index = 0, returnFocus }) {
  const photos = Array.isArray(entry.attachments) ? entry.attachments : [];
  if (photos.length === 0) return null;
  const last = photos.length - 1;
  let current = Math.min(Math.max(0, index), last);

  const dlg = createDialog({ title: t('viewer.title'), variant: 'viewer' });

  const stage = h('div', { class: 'viewer__stage' });
  const caption = h(
    'p',
    { class: 'viewer__caption' },
    h('span', { class: 'viewer__desc', text: entry.description }),
    ' ',
    h('span', { class: 'viewer__date', text: formatDate(entry.date) }),
    ' ',
    h('span', { class: ['viewer__amount', entry.kind === 'expense' && 'viewer__amount--expense'], text: formatMoney(entry.amount) }),
  );
  const counter = h('p', { class: 'viewer__counter', 'aria-live': 'polite' });
  const prev = h('button', { class: 'btn btn--secondary', type: 'button', text: t('viewer.prev') });
  const next = h('button', { class: 'btn btn--secondary', type: 'button', text: t('viewer.next') });
  const nav = h('div', { class: 'viewer__nav' }, prev, next);

  dlg.body.append(stage, caption);
  if (photos.length > 1) dlg.foot.append(counter, nav);
  else dlg.foot.hidden = true;

  function show(i) {
    current = Math.min(Math.max(0, i), last);
    const photo = photos[current];
    const img = h('img', {
      class: 'viewer__img',
      src: photo.url,
      alt: t('viewer.alt', { description: entry.description }),
      loading: 'lazy',
      decoding: 'async',
      width: photo.width || null,
      height: photo.height || null,
    });
    stage.replaceChildren(img);
    counter.textContent = t('viewer.counter', { index: current + 1, total: photos.length });
    const focused = document.activeElement;
    prev.disabled = current === 0;
    next.disabled = current === last;
    // Кнопка под фокусом стала неактивной — фокус на соседнюю, чтобы он не потерялся.
    if (focused === prev && prev.disabled) next.focus();
    if (focused === next && next.disabled) prev.focus();
  }

  prev.addEventListener('click', () => show(current - 1));
  next.addEventListener('click', () => show(current + 1));

  dlg.el.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      show(current - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      show(current + 1);
    }
  });

  // Щипок увеличивает страницу (мелкий текст чека). Пока увеличено, свайп не листает фото,
  // а панорамирование во все стороны отдаётся браузеру (класс is-zoomed, см. styles.css).
  const vv = window.visualViewport;
  const zoomed = () => Boolean(vv && vv.scale > 1.01);
  const syncZoom = () => stage.classList.toggle('is-zoomed', zoomed());
  if (vv) {
    vv.addEventListener('resize', syncZoom);
    dlg.onClose(() => vv.removeEventListener('resize', syncZoom));
  }

  // Свайп: горизонтальное движение одним пальцем по фото.
  let start = null;
  stage.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse') return;
    // Второй палец — это щипок, а не свайп.
    start = event.isPrimary && !zoomed() ? { x: event.clientX, y: event.clientY } : null;
  });
  stage.addEventListener('pointercancel', () => {
    start = null;
  });
  stage.addEventListener('pointerup', (event) => {
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    start = null;
    if (zoomed()) return;
    if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy)) return;
    show(dx < 0 ? current + 1 : current - 1);
  });
  syncZoom();

  show(current);
  dlg.open({ focus: photos.length > 1 ? (next.disabled ? prev : next) : undefined, returnFocus });
  return dlg;
}
