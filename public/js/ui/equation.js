// Уравнение остатка: Внесено − Потрачено = Остаток, полоса и подпись (SPEC §13).
import { h, uid } from '../dom.js';
import { formatMoney, MINUS } from '../format.js';
import { t } from '../i18n/index.js';

function term(modifier, op, label, value) {
  return h(
    'div',
    { class: ['equation__term', `equation__term--${modifier}`] },
    h('span', { class: 'equation__op', 'aria-hidden': 'true', text: op }),
    h(
      'p',
      { class: 'equation__body' },
      h('span', { class: 'equation__label', text: label }),
      ' ',
      h('span', { class: 'equation__value', text: formatMoney(value) }),
    ),
  );
}

function spentCaption(income, expense) {
  let percent = Math.round((expense / income) * 100);
  if (expense > 0 && percent === 0) return t('eq.spentLess');
  if (percent >= 100 && expense < income) percent = 99;
  return t('eq.spent', { percent });
}

/**
 * Длинные суммы — шрифт на ступень меньше, чтобы уравнение не ломалось. Считаем знаки самой
 * длинной суммы вместе с пробелами, «−» и «₸»: 8 цифр («13 000 000 ₸», 12 знаков) — --long,
 * 9 цифр (13–14 знаков) — --xlong, 10 и больше (от 15 знаков) — --xxlong.
 * Иначе на телефоне подпись «Потрачено»/«Жұмсалды» не помещается в свою колонку и рвётся
 * посреди слова, а на планшете плашка «Остаток» уходит отдельной строкой.
 */
export function equationSizeClass(values) {
  const longest = Math.max(...values.map((v) => formatMoney(v).length));
  if (longest > 14) return 'equation--xxlong';
  if (longest > 12) return 'equation--xlong';
  if (longest > 11) return 'equation--long';
  return null;
}

/**
 * totals = { income, expense, balance } в целых тенге.
 * forClient — пояснение про остаток для клиента.
 */
export function equation(totals, { forClient = false } = {}) {
  const income = Number(totals && totals.income) || 0;
  const expense = Number(totals && totals.expense) || 0;
  const balance = Number(totals && totals.balance !== undefined ? totals.balance : income - expense) || 0;
  const overspent = balance < 0;
  const empty = !overspent && income === 0;

  const sizeClass = equationSizeClass([income, expense, balance]);

  const spentShare = overspent ? 1 : income > 0 ? Math.min(expense / income, 1) : 0;
  const barSpent = h('span', { class: 'equation__bar-spent' });
  barSpent.style.width = `${(spentShare * 100).toFixed(3)}%`;

  let caption;
  if (overspent) caption = t('eq.over', { amount: formatMoney(-balance) });
  else if (empty) caption = t('eq.empty');
  else caption = spentCaption(income, expense);

  const headingId = uid('equation');
  return h(
    'section',
    {
      class: ['equation', sizeClass, overspent && 'equation--over', empty && 'equation--empty'],
      'aria-labelledby': headingId,
    },
    h('h2', { class: 'visually-hidden', id: headingId, text: t('eq.label') }),
    h(
      'div',
      { class: 'equation__terms' },
      term('income', '', t('eq.income'), income),
      term('expense', MINUS, t('eq.expense'), expense),
      term('balance', '=', t('eq.balance'), balance),
    ),
    h('div', { class: 'equation__bar', 'aria-hidden': 'true' }, barSpent),
    h('p', { class: 'equation__caption', text: caption }),
    forClient ? h('p', { class: 'equation__note', text: t('eq.clientNote') }) : null,
  );
}
