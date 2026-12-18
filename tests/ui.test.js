// Чистые функции интерфейса, которые можно проверить без браузера.
// Контракт: docs/SPEC.md (v2) §13 «Клиенты» (ссылка «Отправить в WhatsApp»), «Уравнение остатка» (ступени размера).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PUBLIC_DIR } from './helpers.js';

const load = (rel) => import(pathToFileURL(path.join(PUBLIC_DIR, 'js', rel)).href);

describe('WhatsApp: номер для wa.me', () => {
  it('казахстанские записи номера → 7 + 10 цифр', async () => {
    const { whatsappDigits } = await load('ui/invite-panel.js');
    const cases = [
      ['+7 701 123 45 67', '77011234567'],
      ['8 701 123 45 67', '77011234567'],
      ['8(701)123-45-67', '77011234567'],
      ['701 123 45 67', '77011234567'],
      ['(701) 123-45-67', '77011234567'],
      ['7011234567', '77011234567'],
      ['7172 55 66 77', '77172556677'],
      ['', ''],
      [null, ''],
      ['+49 30 1234567', '49301234567'],
    ];
    for (const [input, expected] of cases) assert.equal(whatsappDigits(input), expected, String(input));
  });
});

describe('уравнение остатка: ступени размера по длине сумм (SPEC §13)', () => {
  it('до 7 цифр — обычный размер, 8 — --long, 9 — --xlong, от 10 — --xxlong; минус считается', async () => {
    const { equationSizeClass } = await load('ui/equation.js');
    const cases = [
      [[0, 0, 0], null],
      [[2_500_000, 1_045_000, 1_455_000], null],
      [[9_999_999, 1, 9_999_998], null], // «9 999 999 ₸» — 11 знаков
      [[1, 9_999_999, -9_999_998], 'equation--long'], // «−9 999 998 ₸» — 12 знаков
      [[15_700_000, 13_000_000, 2_700_000], 'equation--long'], // «15 700 000 ₸» — 12 знаков
      [[99_999_999, 10_000_000, 89_999_999], 'equation--long'],
      [[1_000_000, 99_999_999, -98_999_999], 'equation--xlong'], // «−98 999 999 ₸» — 13 знаков
      [[125_000_000, 199_999_999, -74_999_999], 'equation--xlong'], // «125 000 000 ₸» — 13 знаков
      [[1, 999_999_999, -999_999_998], 'equation--xlong'], // «−999 999 998 ₸» — 14 знаков
      [[1_500_000_000, 1_000_000_000, 500_000_000], 'equation--xxlong'], // «1 500 000 000 ₸» — 15 знаков
      [[1, 100_000_000_000, -99_999_999_999], 'equation--xxlong'], // наибольшая сумма (MAX_AMOUNT)
    ];
    for (const [values, expected] of cases) assert.equal(equationSizeClass(values), expected, values.join(' / '));
  });
});
