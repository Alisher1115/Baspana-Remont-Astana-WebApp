// Создание DOM без HTML-строк: данные попадают в страницу только через
// textContent, свойства элементов и setAttribute (SPEC §5.4).

const SVG_NS = 'http://www.w3.org/2000/svg';

function assertSafeName(name) {
  if (/^on/i.test(name)) throw new Error(`dom: обработчики только через prop "on" (${name})`);
  if (name.toLowerCase() === 'style') throw new Error('dom: style="" запрещён CSP, используйте классы');
}

function setAttr(el, name, value) {
  assertSafeName(name);
  if (value === true) el.setAttribute(name, '');
  else el.setAttribute(name, String(value));
}

/** Добавляет детей: строки и числа — текстовыми узлами, массивы разворачиваются, null/false пропускаются. */
export function append(parent, ...children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) append(parent, ...child);
    else if (child instanceof Node) parent.append(child);
    else parent.append(document.createTextNode(String(child)));
  }
  return parent;
}

/**
 * h('button', { class: 'btn', type: 'button', on: { click }, 'aria-label': '…' }, 'Текст')
 * Особые ключи: class (строка или массив), text, on, dataset.
 * Ключи с «-», role и неизвестные элементу — через setAttribute, остальные — как свойства.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  append(el, ...children);
  if (props) applyProps(el, props);
  return el;
}

function applyProps(el, props) {
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    switch (key) {
      case 'class':
        el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
        break;
      case 'text':
        el.textContent = String(value);
        break;
      case 'on':
        for (const [type, handler] of Object.entries(value)) {
          if (handler) el.addEventListener(type, handler);
        }
        break;
      case 'dataset':
        for (const [k, v] of Object.entries(value)) el.dataset[k] = String(v);
        break;
      default:
        assertSafeName(key);
        if (key.includes('-') || key === 'role' || key === 'for' || !(key in el)) setAttr(el, key, value);
        else el[key] = value;
    }
  }
}

/** SVG-элемент (иконки). Атрибуты — только setAttribute. */
export function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.setAttribute('class', Array.isArray(v) ? v.filter(Boolean).join(' ') : v);
      else setAttr(el, k, v);
    }
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

// Иконки-обводки 24×24 (пути без данных пользователя).
const ICONS = {
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
  pencil: ['M4 20h4L19 9a2.83 2.83 0 0 0-4-4L4 16v4z', 'M13.5 6.5l4 4'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  receipt: ['M6 3h12v18l-3-2-3 2-3-2-3 2z', 'M9 8h6', 'M9 12h6'],
  camera: ['M4 8h3l2-3h6l2 3h3v11H4z', { circle: [12, 13, 3.5] }],
  user: [{ circle: [12, 8, 4] }, 'M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5'],
  caret: ['M7 10l5 5 5-5'],
};

/** Иконка-обводка 24×24, декоративная (aria-hidden). */
export function icon(name, className = 'icon') {
  return s(
    'svg',
    {
      class: className,
      viewBox: '0 0 24 24',
      width: '20',
      height: '20',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    ...ICONS[name].map((part) =>
      typeof part === 'string'
        ? s('path', { d: part })
        : s('circle', { cx: part.circle[0], cy: part.circle[1], r: part.circle[2] }),
    ),
  );
}

let idCounter = 0;
export function uid(prefix = 'id') {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Заменяет содержимое контейнера. */
export function mount(container, ...children) {
  container.replaceChildren();
  append(container, ...children);
  return container;
}

/**
 * Перерисовка с сохранением фокуса: элемент с data-focus-key после перерисовки
 * получает фокус снова (переключатель языка, поиск).
 */
export function preserveFocus(redraw) {
  const active = document.activeElement;
  const key = active && active.dataset ? active.dataset.focusKey : null;
  const selection =
    key && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
  redraw();
  if (!key) return;
  const next = document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`);
  if (!next || next === active) return;
  next.focus({ preventScroll: true });
  if (selection && typeof next.setSelectionRange === 'function') {
    try {
      next.setSelectionRange(selection[0], selection[1]);
    } catch {
      // type=search/email без выделения — не страшно
    }
  }
}
