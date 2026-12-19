// Словари интерфейса и сервера: одинаковые ключи ru/kk, переводы всех кодов ошибок, термины глоссария.
// Контракт: docs/SPEC.md (v2) §6 (коды ошибок), §10.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PUBLIC_DIR, SERVER_DIR, ERROR_CODES } from './helpers.js';

const PLURAL_FORMS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const KAZAKH_LETTERS = /[әғқңөұүһіӘҒҚҢӨҰҮҺІ]/u;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPluralLeaf = (v) => isObj(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => PLURAL_FORMS.has(k)) && 'other' in v;

/** Словарь из модуля: default export, export const <lang> или единственный объект-экспорт. */
async function loadDict(file, lang) {
  const mod = await import(pathToFileURL(file).href);
  let d = mod.default;
  if (!isObj(d)) d = mod[lang];
  if (!isObj(d)) {
    const objs = Object.values(mod).filter(isObj);
    if (objs.length === 1) d = objs[0];
  }
  assert.ok(isObj(d), `${file}: ожидался словарь (default export или export const ${lang}); экспорты: ${Object.keys(mod).join(', ')}`);
  return d;
}

/** Плоская карта ключей: вложенные объекты → «a.b.c»; объект форм множественного числа — лист. */
function flatten(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isObj(v) && !isPluralLeaf(v)) flatten(v, key, out);
    else out.set(key, v);
  }
  return out;
}

const stringsOf = (v) => (typeof v === 'string' ? [v] : isPluralLeaf(v) ? Object.values(v).filter((x) => typeof x === 'string') : []);
const placeholders = (v) => new Set(stringsOf(v).flatMap((s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1])));
const allText = (map) => [...map.values()].flatMap(stringsOf).join('\n');

async function loadPair(dir) {
  const ru = flatten(await loadDict(path.join(dir, 'ru.js'), 'ru'));
  const kk = flatten(await loadDict(path.join(dir, 'kk.js'), 'kk'));
  return { ru, kk };
}

function assertSameKeys({ ru, kk }, where) {
  const onlyRu = [...ru.keys()].filter((k) => !kk.has(k));
  const onlyKk = [...kk.keys()].filter((k) => !ru.has(k));
  assert.deepEqual(onlyRu, [], `${where}: ключи есть в ru.js, но нет в kk.js`);
  assert.deepEqual(onlyKk, [], `${where}: ключи есть в kk.js, но нет в ru.js`);
  assert.ok(ru.size > 0, `${where}: словарь не пустой`);
}

function assertValues({ ru, kk }, where) {
  for (const [lang, map] of [['ru', ru], ['kk', kk]]) {
    for (const [k, v] of map) {
      const ok =
        (typeof v === 'string' && v.trim().length > 0) ||
        typeof v === 'function' ||
        (isPluralLeaf(v) && Object.values(v).every((x) => typeof x === 'string' && x.trim().length > 0));
      assert.ok(ok, `${where} ${lang}: «${k}» — непустая строка, функция или формы множественного числа`);
    }
  }
  for (const [k, v] of ru) {
    const a = [...placeholders(v)].sort();
    const b = [...placeholders(kk.get(k))].sort();
    if (typeof v === 'function' || typeof kk.get(k) === 'function') continue;
    assert.deepEqual(b, a, `${where}: подстановки {…} в «${k}» совпадают в ru и kk`);
  }
}

function assertLooksKazakh({ ru, kk }, where) {
  assert.match(allText(kk), KAZAKH_LETTERS, `${where}: kk.js на казахском`);
  const strings = [...ru.keys()].filter((k) => typeof ru.get(k) === 'string' && typeof kk.get(k) === 'string');
  const same = strings.filter((k) => ru.get(k) === kk.get(k));
  assert.ok(same.length < strings.length / 2, `${where}: kk.js не копия ru.js (совпадает ${same.length} из ${strings.length})`);
}

function assertTerms(map, terms, where) {
  const text = allText(map).toLowerCase();
  const missing = terms.filter((w) => !text.includes(w.toLowerCase()));
  assert.deepEqual(missing, [], `${where}: термины глоссария §10`);
}

const noInstagram = (map, where) => {
  for (const [k, v] of map) {
    assert.ok(!/instagram/i.test(k) && !stringsOf(v).some((s) => /instagram/i.test(s)), `${where}: Instagram удалён (ключ «${k}»)`);
  }
};

/** Вход только через Google: Apple не упоминается ни в ключах, ни в текстах. */
const noApple = (map, where) => {
  for (const [k, v] of map) {
    assert.ok(!/apple/i.test(k) && !stringsOf(v).some((s) => /apple/i.test(s)), `${where}: Apple удалён (ключ «${k}»)`);
  }
};

// ---------------------------------------------------------------------------
describe('словари интерфейса public/js/i18n (§10)', () => {
  const dir = path.join(PUBLIC_DIR, 'js', 'i18n');

  it('ru.js и kk.js — одинаковый набор ключей, значения непустые, подстановки совпадают', async () => {
    const pair = await loadPair(dir);
    assertSameKeys(pair, 'public/js/i18n');
    assertValues(pair, 'public/js/i18n');
    assertLooksKazakh(pair, 'public/js/i18n');
  });

  it('для каждого кода ошибки §6 есть errors.<code> в обоих словарях', async () => {
    const { ru, kk } = await loadPair(dir);
    for (const [lang, map] of [['ru', ru], ['kk', kk]]) {
      const missing = ERROR_CODES.filter((c) => !map.has(`errors.${c}`));
      assert.deepEqual(missing, [], `${lang}.js: нет переводов errors.<code>`);
      for (const c of ERROR_CODES) {
        const v = map.get(`errors.${c}`);
        assert.ok((typeof v === 'string' && v.trim()) || typeof v === 'function', `${lang}.js: errors.${c} — текст`);
      }
    }
  });

  it('термины глоссария: ru и kk', async () => {
    const { ru, kk } = await loadPair(dir);
    assertTerms(
      ru,
      ['Доход', 'Расход', 'Внесено', 'Потрачено', 'Остаток', 'Скачать PDF', 'Войти через Google', 'Вход в кабинет', 'Выйти', 'Сохранить', 'Отмена', 'Удалить', 'Изменить', 'В работе', 'Завершённые', 'Настройки', 'Уведомления', 'Загрузка…', 'Новое', 'Изменено', 'Фото чеков'],
      'ru.js',
    );
    assertTerms(
      kk,
      ['Кіріс', 'Шығыс', 'Төленді', 'Жұмсалды', 'Қалдық', 'Нысан', 'Жазба', 'PDF жүктеу', 'Google арқылы кіру', 'Кабинетке кіру', 'Шығу', 'Сақтау', 'Болдырмау', 'Жою', 'Өзгерту', 'Жұмыста', 'Аяқталған', 'Барлығы', 'Баптаулар', 'Хабарламалар', 'Жүктелуде', 'Жаңа', 'Өзгертілді', 'Чек фотолары'],
      'kk.js',
    );
  });

  it('Instagram нигде не упоминается', async () => {
    const { ru, kk } = await loadPair(dir);
    noInstagram(ru, 'ru.js');
    noInstagram(kk, 'kk.js');
  });

  it('вход только через Google: Apple не упоминается; приглашение и WhatsApp говорят, что нужен аккаунт Google', async () => {
    const { ru, kk } = await loadPair(dir);
    noApple(ru, 'ru.js');
    noApple(kk, 'kk.js');
    for (const key of ['invite.lead', 'invite.whatsapp']) {
      assert.ok(String(ru.get(key)).includes('Для входа нужен аккаунт Google (например, почта Gmail).'), `ru.js: ${key}`);
      assert.ok(String(kk.get(key)).includes('Кіру үшін Google аккаунты қажет (мысалы, Gmail поштасы).'), `kk.js: ${key}`);
    }
    assert.ok(String(ru.get('invite.whatsapp')).trimEnd().endsWith('{url}'), 'ru.js: ссылка — в конце сообщения WhatsApp');
    assert.ok(String(kk.get('invite.whatsapp')).trimEnd().endsWith('{url}'), 'kk.js: ссылка — в конце сообщения WhatsApp');
  });

  it('письма не в «Спам»: адрес отправителя {email}, кнопка Gmail «Не спам» / «Спам емес», в WhatsApp — {senderHint}', async () => {
    const { ru, kk } = await loadPair(dir);
    for (const [lang, map] of [['ru', ru], ['kk', kk]]) {
      for (const key of ['invite.senderHint', 'settings.notifyFrom']) {
        assert.ok(String(map.get(key)).includes('{email}'), `${lang}.js: ${key} с {email}`);
        assert.ok(String(map.get(key)).includes('«Спам»'), `${lang}.js: ${key} называет папку «Спам»`);
      }
      assert.ok(String(map.get('invite.whatsapp')).includes('{senderHint}'), `${lang}.js: invite.whatsapp с {senderHint}`);
    }
    assert.ok(ru.get('settings.notifyFrom').includes('«Не спам»'), 'ru.js: кнопка Gmail «Не спам»');
    assert.ok(kk.get('settings.notifyFrom').includes('«Спам емес»'), 'kk.js: кнопка Gmail «Спам емес»');
    for (const key of ['invite.senderHint', 'settings.notifyFrom']) assert.match(kk.get(key), /контактілерге/, `kk.js: ${key}`);
  });
});

describe('серверные словари server/i18n (§10)', () => {
  const dir = path.join(SERVER_DIR, 'i18n');

  it('ru.js и kk.js — одинаковый набор ключей, значения непустые, подстановки совпадают', async () => {
    const pair = await loadPair(dir);
    assertSameKeys(pair, 'server/i18n');
    assertValues(pair, 'server/i18n');
    assertLooksKazakh(pair, 'server/i18n');
  });

  it('строки писем, PDF и страницы отписки — термины ru и kk', async () => {
    const { ru, kk } = await loadPair(dir);
    assertTerms(
      ru,
      ['Внесено', 'Потрачено', 'Остаток', 'Доходы', 'Расходы', 'Отчёт по объекту', 'Открыть в кабинете', 'Отключить уведомления', 'Уведомления отключены', 'Фото чеков'],
      'server ru.js',
    );
    assertTerms(kk, ['Төленді', 'Жұмсалды', 'Қалдық', 'Кірістер', 'Шығыстар', 'Хабарлама', 'Чек фотолары'], 'server kk.js');
    for (const map of [ru, kk]) {
      const s = String(map.get('mail.addContact'));
      assert.ok(s.includes('{email}') && s.includes('«Спам»'), `mail.addContact: {email} и «Спам» — ${s}`);
    }
    noInstagram(ru, 'server ru.js');
    noInstagram(kk, 'server kk.js');
    noApple(ru, 'server ru.js');
    noApple(kk, 'server kk.js');
  });
});
