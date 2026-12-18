// «Скачать PDF» — маленькое меню-раскрывашка с обычными ссылками download (SPEC §13).
// Это не ARIA-menu, а disclosure: кнопка aria-expanded + список ссылок.
import { h, icon, uid } from '../dom.js';
import { reportUrl } from '../api.js';
import { t, getLang } from '../i18n/index.js';

export function pdfMenu({ objectId, hasPhotos, onCleanup }) {
  const listId = uid('pdf');
  const toggle = h(
    'button',
    {
      class: 'btn btn--secondary pdf-menu__toggle',
      type: 'button',
      'aria-expanded': 'false',
      'aria-controls': listId,
      dataset: { focusKey: 'pdf-toggle' },
    },
    t('pdf.button'),
    icon('caret', 'icon pdf-menu__caret'),
  );

  const lang = getLang();
  const items = [
    h('li', null, h('a', { class: 'pdf-menu__item', href: reportUrl(objectId, { lang, photos: false }), download: '', text: t('pdf.report') })),
  ];
  if (hasPhotos) {
    items.push(
      h('li', null, h('a', { class: 'pdf-menu__item', href: reportUrl(objectId, { lang, photos: true }), download: '', text: t('pdf.reportPhotos') })),
    );
  }
  const list = h('ul', { class: 'pdf-menu__list', id: listId, hidden: true }, items);
  const root = h('div', { class: 'pdf-menu' }, toggle, list);

  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';
  // Список выровнен по правому краю кнопки; если так он вылезает за левый край экрана
  // (кнопки перенеслись влево, например iPad в портрете), — выравниваем по левому краю.
  const place = () => {
    list.classList.remove('pdf-menu__list--start');
    if (list.getBoundingClientRect().left < 8) list.classList.add('pdf-menu__list--start');
  };
  const setOpen = (open, { focusToggle = false } = {}) => {
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    list.hidden = !open;
    if (open) place();
    if (!open && focusToggle) toggle.focus();
  };

  toggle.addEventListener('click', () => {
    const open = !isOpen();
    setOpen(open);
    if (open) list.querySelector('a').focus();
  });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      event.preventDefault();
      setOpen(false, { focusToggle: true });
    }
  });
  // Выбор пункта: скачивание идёт само, меню закрываем.
  list.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a')) setOpen(false);
  });
  // Закрываем, только когда фокус ушёл на известный элемент вне меню (Tab). Safari и все браузеры
  // на iOS (WebKit) не фокусируют ссылку при нажатии: на mousedown фокус уходит на предка
  // (<main tabindex="-1">) или в никуда — если закрыть меню здесь, щелчок не попадёт в ссылку
  // и PDF не скачается. Нажатие вне меню ловит pointerdown на документе, Esc — keydown выше.
  root.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    if (isOpen() && next instanceof Node && !root.contains(next) && !next.contains(root)) setOpen(false);
  });
  // pointerdown, а не click: на iOS click по «некликабельным» элементам до документа не доходит.
  const onDocPointer = (event) => {
    if (isOpen() && !root.contains(event.target)) setOpen(false);
  };
  document.addEventListener('pointerdown', onDocPointer);
  if (onCleanup) onCleanup(() => document.removeEventListener('pointerdown', onDocPointer));

  return root;
}
