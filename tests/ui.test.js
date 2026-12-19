// Чистые функции интерфейса, которые можно проверить без браузера.
// Контракт: docs/SPEC.md (v2) §13 «Клиенты» (ссылка «Отправить в WhatsApp»), «Уравнение остатка» (ступени размера),
// §5.7 и §13 «Вход» (ссылка на политику конфиденциальности).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PUBLIC_DIR } from './helpers.js';

const load = (rel) => import(pathToFileURL(path.join(PUBLIC_DIR, 'js', rel)).href);

describe('WhatsApp: номер и текст для wa.me', () => {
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

  it('текст: адрес отправителя писем известен — перед ссылкой совет добавить его в контакты; неизвестен — как раньше', async () => {
    const { whatsappText, whatsappUrl } = await load('ui/invite-panel.js');
    const url = 'https://cabinet.example.kz/invite/abc_DEF-123';
    const sender = 'baspana.remont.astana@gmail.com';
    const head = 'Здравствуйте, Айгерим! Это Baspana Remont Astana. Для входа нужен аккаунт Google (например, почта Gmail).';
    const tail = `По ссылке — кабинет с расходами по вашему ремонту: ${url}`;
    assert.equal(whatsappText({ name: 'Айгерим', url, lang: 'ru' }), `${head} ${tail}`);
    const ru = whatsappText({ name: 'Айгерим', url, lang: 'ru', senderEmail: sender });
    assert.equal(
      ru,
      `${head} Письма о новых записях будут приходить с адреса ${sender} — добавьте его в контакты, чтобы они не попадали в «Спам». ${tail}`,
    );
    const kkPlain = whatsappText({ name: 'Ерлан', url, lang: 'kk' });
    const kk = whatsappText({ name: 'Ерлан', url, lang: 'kk', senderEmail: sender });
    assert.ok(!kkPlain.includes('Спам') && !/ {2}/.test(kkPlain), kkPlain);
    assert.ok(kk.includes(`${sender} мекенжайынан келеді`) && kk.includes('контактілерге'), kk);
    for (const text of [ru, kk, kkPlain]) {
      assert.ok(text.endsWith(url), 'ссылка — в конце сообщения');
      assert.ok(!/ {2}/.test(text), 'без двойных пробелов');
    }

    const link = whatsappUrl({ name: 'Айгерим', phone: '8 701 123 45 67', url, lang: 'ru', senderEmail: sender });
    assert.match(link, /^https:\/\/wa\.me\/77011234567\?text=[A-Za-z0-9%._~*'()!-]+$/, 'текст закодирован целиком');
    assert.equal(new URL(link).searchParams.get('text'), ru, 'после раскодирования — тот же текст');
    assert.equal(new URL(whatsappUrl({ name: 'Айгерим', url, lang: 'ru' })).searchParams.get('text'), `${head} ${tail}`);
  });

  it('адрес в сообщение — только если письма клиенту включены и у владельца есть senderEmail', async (t) => {
    const { inviteSenderEmail } = await load('ui/invite-panel.js');
    const { setUser } = await load('session.js');
    const sender = 'baspana.remont.astana@gmail.com';
    const client = { name: 'Айгерим', phone: '', lang: 'ru', notify: true };
    t.after(() => setUser(null));
    setUser({ id: 1, name: 'Азина', role: 'admin', lang: 'ru', senderEmail: sender });
    assert.equal(inviteSenderEmail(client), sender);
    assert.equal(inviteSenderEmail({ ...client, notify: false }), '', 'письма выключены — писем не будет, не обещаем');
    assert.equal(inviteSenderEmail({ ...client, notify: undefined }), '', 'неизвестно — не обещаем');
    setUser({ id: 1, name: 'Азина', role: 'admin', lang: 'ru' });
    assert.equal(inviteSenderEmail(client), '', 'без SMTP (и в демо) адреса нет');
  });
});

describe('настройки клиента: с какого адреса приходят письма (SPEC §13 «Настройки»)', () => {
  it('строка — только клиенту, когда адрес отправителя известен и письма ему идут', async (t) => {
    const { senderHintText } = await load('views/settings.js');
    const { setLang } = await load('i18n/index.js');
    const sender = 'baspana.remont.astana@gmail.com';
    const client = { id: 2, name: 'Айгерим', email: 'a@example.com', role: 'client', lang: 'ru', notify: true, notifyEmail: 'a@example.com', senderEmail: sender };
    t.after(installFakeDom());
    try {
      setLang('ru', { persist: false });
      assert.equal(
        senderHintText(client),
        `Письма приходят с адреса ${sender}. Если письмо попало в «Спам», откройте его и нажмите «Не спам», а адрес добавьте в контакты.`,
      );
      setLang('kk', { persist: false });
      assert.match(senderHintText(client), /мекенжайынан келеді.*«Спам емес»/);
    } finally {
      setLang('ru', { persist: false });
    }
    const cases = [
      [{ ...client, role: 'admin' }, 'владельцу — нет'],
      [{ ...client, senderEmail: undefined }, 'адрес неизвестен (нет SMTP, демо) — нет'],
      [{ ...client, notify: false }, 'письма выключены — нет'],
      [{ ...client, email: null, notifyEmail: null }, 'почты клиента нет — нет'],
      [null, 'не вошёл'],
    ];
    for (const [user, what] of cases) assert.equal(senderHintText(user), '', what);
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

// Минимальная подмена DOM для dom.js (createElement, текст, атрибуты, append) — без браузера.
function installFakeDom() {
  class FakeNode {}
  class FakeText extends FakeNode {
    constructor(text) {
      super();
      this.data = String(text);
    }
    get textContent() {
      return this.data;
    }
  }
  class FakeElement extends FakeNode {
    constructor(tag) {
      super();
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = {};
      this.className = '';
      this.dataset = {};
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }
    getAttribute(name) {
      return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
    }
    addEventListener() {}
    get textContent() {
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(value) {
      this.children = [new FakeText(value)];
    }
  }
  const saved = { Node: globalThis.Node, document: globalThis.document };
  globalThis.Node = FakeNode;
  globalThis.document = {
    documentElement: {},
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(text),
  };
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  };
}

describe('политика конфиденциальности: ссылка во входе, приглашении и настройках (SPEC §5.7, §13)', () => {
  it('privacyHref: русский — /privacy, казахский — /privacy?lang=kk', async () => {
    const { privacyHref, PRIVACY_PATH } = await load('ui/privacy-link.js');
    assert.equal(PRIVACY_PATH, '/privacy');
    assert.equal(privacyHref('ru'), '/privacy');
    assert.equal(privacyHref('kk'), '/privacy?lang=kk');
    assert.equal(privacyHref(undefined), '/privacy');
  });

  it('splitAtLink: текст до и после {link}; без {link} — ссылка в конце', async () => {
    const { splitAtLink } = await load('ui/privacy-link.js');
    assert.deepEqual(splitAtLink('по {link}.'), ['по ', '.']);
    assert.deepEqual(splitAtLink('{link}'), ['', '']);
    assert.deepEqual(splitAtLink('Текст'), ['Текст ', '']);
  });

  it('словари: login.privacy с одним {link}, тексты ссылок есть в ru и kk', async () => {
    const ru = (await load('i18n/ru.js')).default;
    const kk = (await load('i18n/kk.js')).default;
    for (const [lang, dict] of [['ru', ru], ['kk', kk]]) {
      assert.equal(dict['login.privacy'].split('{link}').length, 2, `${lang}: ровно один {link}`);
      assert.ok(dict['login.privacyLink'].trim(), `${lang}: текст ссылки`);
      assert.ok(dict['settings.privacy'].trim(), `${lang}: ссылка в настройках`);
    }
    assert.equal(
      ru['login.privacy'].replace('{link}', ru['login.privacyLink']),
      'Входя, вы соглашаетесь с обработкой персональных данных по политике конфиденциальности.',
    );
    assert.match(kk['login.privacy'] + kk['login.privacyLink'], /[әғқңөұүһі]/u);
  });

  it('privacyConsent: строка «Входя, вы соглашаетесь…» со ссылкой на /privacy на текущем языке', async (t) => {
    t.after(installFakeDom());
    const { privacyConsent, privacyLink } = await load('ui/privacy-link.js');
    const { setLang } = await load('i18n/index.js');
    try {
      setLang('ru', { persist: false });
      const note = privacyConsent();
      assert.equal(note.tagName, 'P');
      assert.equal(note.className, 'privacy-note');
      assert.equal(note.textContent, 'Входя, вы соглашаетесь с обработкой персональных данных по политике конфиденциальности.');
      const link = note.children.find((c) => c.tagName === 'A');
      assert.ok(link, 'в строке есть ссылка');
      assert.equal(link.getAttribute('href'), '/privacy');
      assert.equal(link.textContent, 'политике конфиденциальности');
      assert.equal(link.className, 'privacy-note__link');
      assert.equal(link.getAttribute('target'), null, 'в той же вкладке: страницу отдаёт сервер');

      setLang('kk', { persist: false });
      const kk = privacyConsent();
      const kkLink = kk.children.find((c) => c.tagName === 'A');
      assert.equal(kkLink.getAttribute('href'), '/privacy?lang=kk');
      assert.match(kk.textContent, /құпиялылық саясатына/);

      const settings = privacyLink('settings__privacy');
      assert.equal(settings.className, 'privacy-note privacy-note--standalone settings__privacy');
      assert.equal(settings.children[0].getAttribute('href'), '/privacy?lang=kk');
      assert.equal(settings.textContent, 'Құпиялылық саясаты');
    } finally {
      setLang('ru', { persist: false });
    }
  });

  it('router.js: /privacy открывается обычным переходом (сервер), а не экраном интерфейса', () => {
    const source = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'router.js'), 'utf8');
    const body = /function isServerPath\(pathname\) \{([\s\S]*?)\n\}/.exec(source);
    assert.ok(body, 'в router.js есть isServerPath');
    assert.match(body[1], /pathname === '\/privacy'/);
  });
});
