// Поля форм, переключатели, ввод суммы, подтверждение «на месте».
import { h, uid } from '../dom.js';
import { groupDigits } from '../format.js';
import { errorText } from '../api.js';
import { t } from '../i18n/index.js';

/**
 * Поле с подписью, подсказкой и местом для ошибки (ошибка — под полем).
 * control — готовый <input>/<textarea>/<select> или обёртка, в которой он лежит (тогда передать input).
 */
export function field({ label, control, input = control, hint, srSuffix, className }) {
  if (!input.id) input.id = uid('field');
  const hintEl = hint ? h('p', { class: 'field__hint', id: uid('hint'), text: hint }) : null;
  const errorEl = h('p', { class: 'field__error', id: uid('error') });
  const labelEl = h(
    'label',
    { class: 'field__label', htmlFor: input.id },
    label,
    srSuffix ? h('span', { class: 'visually-hidden', text: ` ${srSuffix}` }) : null,
  );
  const root = h('div', { class: ['field', className] }, labelEl, control, hintEl, errorEl);

  const describe = (withError) => {
    const ids = [withError && errorEl.id, hintEl && hintEl.id].filter(Boolean);
    if (ids.length) input.setAttribute('aria-describedby', ids.join(' '));
    else input.removeAttribute('aria-describedby');
  };
  describe(false);

  return {
    root,
    input,
    setError(message) {
      errorEl.textContent = message;
      input.setAttribute('aria-invalid', 'true');
      root.classList.add('field--invalid');
      describe(true);
    },
    clearError() {
      if (!errorEl.textContent) return;
      errorEl.textContent = '';
      input.removeAttribute('aria-invalid');
      root.classList.remove('field--invalid');
      describe(false);
    },
    get hasError() {
      return errorEl.textContent !== '';
    },
  };
}

export function textInput(props = {}) {
  return h('input', { class: 'input', type: 'text', ...props });
}

export function textArea(props = {}) {
  return h('textarea', { class: 'input input--area', ...props });
}

export function selectInput(props = {}, options = []) {
  return h(
    'select',
    { class: 'input input--select', ...props },
    options.map((opt) => h('option', { value: opt.value, text: opt.label, disabled: opt.disabled || null })),
  );
}

/** Общая строка ошибки формы (без поля) — над кнопками. */
export function formError() {
  const el = h('p', { class: 'form-error', role: 'alert' });
  return {
    el,
    set(message) {
      el.textContent = message;
    },
    clear() {
      el.textContent = '';
    },
  };
}

/**
 * Ошибка сервера → под нужное поле (если оно есть в fields) или в общую строку.
 * Возвращает поле, получившее ошибку (для фокуса).
 */
export function showServerError(err, fields, general) {
  const message = errorText(err);
  const target = err && err.field ? fields[err.field] : null;
  if (target) {
    target.setError(message);
    target.input.focus();
    return target;
  }
  general.set(message);
  return null;
}

/**
 * Сегментный переключатель на радиокнопках (стрелки работают сами).
 * options: [{ value, label, modifier? }]
 */
export function segmented({ legend, options, value, onChange, className, legendVisible = false }) {
  const name = uid('seg');
  const inputs = [];
  const root = h(
    'fieldset',
    { class: ['segmented', className] },
    h('legend', { class: legendVisible ? 'field__label' : 'visually-hidden', text: legend }),
    h(
      'div',
      { class: 'segmented__options' },
      options.map((opt) => {
        const input = h('input', {
          class: 'segmented__input',
          type: 'radio',
          name,
          value: opt.value,
          checked: opt.value === value,
          on: { change: () => onChange && onChange(opt.value) },
        });
        inputs.push(input);
        return h(
          'label',
          { class: ['segmented__option', opt.modifier && `segmented__option--${opt.modifier}`] },
          input,
          h('span', { class: 'segmented__label', text: opt.label }),
          opt.count !== undefined ? h('span', { class: 'segmented__count', text: String(opt.count) }) : null,
        );
      }),
    ),
  );
  return {
    root,
    inputs,
    get value() {
      const checked = inputs.find((i) => i.checked);
      return checked ? checked.value : null;
    },
    set value(next) {
      for (const input of inputs) input.checked = input.value === next;
    },
    focus() {
      (inputs.find((i) => i.checked) || inputs[0]).focus();
    },
  };
}

/** Флажок с подписью (в том числе role="switch"). */
export function checkbox({ label, checked = false, hint, asSwitch = false, onChange }) {
  const input = h('input', {
    class: asSwitch ? 'switch__input' : 'checkbox__input',
    type: 'checkbox',
    id: uid('check'),
    checked,
    role: asSwitch ? 'switch' : null,
    on: { change: (e) => onChange && onChange(e.target.checked) },
  });
  const hintEl = hint ? h('p', { class: 'field__hint', id: uid('hint'), text: hint }) : null;
  if (hintEl) input.setAttribute('aria-describedby', hintEl.id);
  const root = h(
    'div',
    { class: asSwitch ? 'switch' : 'checkbox' },
    h(
      'label',
      { class: asSwitch ? 'switch__label' : 'checkbox__label', htmlFor: input.id },
      input,
      asSwitch ? h('span', { class: 'switch__track', 'aria-hidden': 'true' }) : null,
      h('span', { class: asSwitch ? 'switch__text' : 'checkbox__text', text: label }),
    ),
    hintEl,
  );
  return { root, input, hintEl };
}

function countDigits(text) {
  let n = 0;
  for (const ch of text) if (ch >= '0' && ch <= '9') n += 1;
  return n;
}

function caretAfterDigits(text, digits) {
  if (digits <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] >= '0' && text[i] <= '9') {
      seen += 1;
      if (seen === digits) return i + 1;
    }
  }
  return text.length;
}

/**
 * Поле суммы в целых тенге: inputmode="numeric", разряды через пробел прямо при вводе,
 * курсор остаётся на месте. Запятая или точка — сразу ошибка под полем.
 * onState('decimal' | 'ok') — чтобы форма показала/сняла ошибку.
 */
export function amountInput({ value, onState } = {}) {
  const input = h('input', {
    class: 'amount__input',
    type: 'text',
    inputMode: 'numeric',
    autocomplete: 'off',
    enterKeyHint: 'next',
    value: value ? groupDigits(String(value)) : '',
  });
  input.spellcheck = false;

  const reformat = () => {
    const raw = input.value;
    if (/[.,]/.test(raw)) {
      if (onState) onState('decimal');
      return;
    }
    const caret = input.selectionStart ?? raw.length;
    let before = countDigits(raw.slice(0, caret));
    const allDigits = raw.replace(/\D/g, '');
    const digits = allDigits.replace(/^0+(?=\d)/, '');
    before = Math.max(0, before - (allDigits.length - digits.length));
    const formatted = groupDigits(digits);
    if (formatted !== raw) {
      input.value = formatted;
      if (document.activeElement === input) {
        const pos = caretAfterDigits(formatted, before);
        input.setSelectionRange(pos, pos);
      }
    }
    if (onState) onState('ok');
  };

  // Удаление «через» пробел-разделитель удаляет соседнюю цифру, а не пробел.
  input.addEventListener('beforeinput', (event) => {
    const start = input.selectionStart;
    if (start === null || start !== input.selectionEnd) return;
    const text = input.value;
    if (event.inputType === 'deleteContentBackward' && start >= 2 && text[start - 1] === ' ') {
      event.preventDefault();
      input.value = text.slice(0, start - 2) + text.slice(start - 1);
      input.setSelectionRange(start - 2, start - 2);
      reformat();
    } else if (event.inputType === 'deleteContentForward' && text[start] === ' ' && start + 1 < text.length) {
      event.preventDefault();
      input.value = text.slice(0, start + 1) + text.slice(start + 2);
      input.setSelectionRange(start, start);
      reformat();
    }
  });
  input.addEventListener('input', reformat);

  const root = h(
    'div',
    { class: 'amount' },
    input,
    h('span', { class: 'amount__suffix', 'aria-hidden': 'true', text: '₸' }),
  );
  return { root, input };
}

/**
 * Подтверждение «на месте»: кнопка-триггер заменяется вопросом и двумя кнопками.
 * onConfirm — async; при ошибке текст показывается тут же, кнопки снова активны.
 */
export function confirmInline({
  label,
  question,
  confirmLabel = t('common.delete'),
  cancelLabel = t('common.keep'),
  onConfirm,
  triggerClass = 'btn btn--danger-text',
  triggerProps = {},
}) {
  const root = h('div', { class: 'confirm' });
  const trigger = h('button', { class: triggerClass, type: 'button', text: label, ...triggerProps });

  const showTrigger = (focus) => {
    root.replaceChildren(trigger);
    root.classList.remove('confirm--open');
    if (focus) trigger.focus();
  };

  trigger.addEventListener('click', () => {
    const error = h('p', { class: 'form-error', role: 'alert' });
    const yes = h('button', { class: 'btn btn--danger', type: 'button', text: confirmLabel });
    const no = h('button', { class: 'btn btn--secondary', type: 'button', text: cancelLabel });
    no.addEventListener('click', () => showTrigger(true));
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      no.disabled = true;
      error.textContent = '';
      try {
        await onConfirm();
      } catch (err) {
        error.textContent = errorText(err);
        yes.disabled = false;
        no.disabled = false;
        yes.focus();
      }
    });
    const questionId = uid('confirm');
    root.classList.add('confirm--open');
    root.replaceChildren(
      h(
        'div',
        { class: 'confirm__box', role: 'group', 'aria-labelledby': questionId },
        h('p', { class: 'confirm__question', id: questionId, text: question }),
        error,
        h('div', { class: 'confirm__actions' }, yes, no),
      ),
    );
    no.focus();
  });

  showTrigger(false);
  return root;
}
