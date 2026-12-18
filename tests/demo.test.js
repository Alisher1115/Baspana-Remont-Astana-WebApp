// Демо-версия (страница-артефакт, scripts/build-demo.js): замены модулей совпадают с оригиналами
// по экспортам, флаги DEMO и CAN_UPLOAD_PHOTOS, переводы ошибок «сервера» демо, текст полосы «Демо-версия».
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, PUBLIC_DIR } from './helpers.js';

const DEMO_DIR = path.join(ROOT, 'demo');
const load = (file) => import(pathToFileURL(file).href);
const exportsOf = async (file) => Object.keys(await load(file)).sort();

describe('демо: замены модулей при сборке', () => {
  it('demo/config.js экспортирует то же, что public/js/config.js', async () => {
    const real = await exportsOf(path.join(PUBLIC_DIR, 'js', 'config.js'));
    const demo = await exportsOf(path.join(DEMO_DIR, 'config.js'));
    assert.deepEqual(demo, real);
    for (const name of ['DEMO', 'CAN_UPLOAD_PHOTOS', 'setCanUploadPhotos']) assert.ok(real.includes(name), `экспорт ${name}`);
  });

  it('demo/router-hash.js экспортирует то же, что public/js/router.js', async () => {
    const real = await exportsOf(path.join(PUBLIC_DIR, 'js', 'router.js'));
    const demo = await exportsOf(path.join(DEMO_DIR, 'router-hash.js'));
    assert.deepEqual(demo, real);
    assert.ok(real.includes('currentPath'), 'currentPath — путь экрана для шапки (app.js)');
  });

  it('DEMO: false в кабинете на сервере, true в демо', async () => {
    assert.equal((await load(path.join(PUBLIC_DIR, 'js', 'config.js'))).DEMO, false);
    assert.equal((await load(path.join(DEMO_DIR, 'config.js'))).DEMO, true);
  });

  it('CAN_UPLOAD_PHOTOS — живая привязка: setCanUploadPhotos меняет значение у импортировавших', async () => {
    for (const file of [path.join(PUBLIC_DIR, 'js', 'config.js'), path.join(DEMO_DIR, 'config.js')]) {
      const config = await load(file);
      assert.equal(config.CAN_UPLOAD_PHOTOS, true, `${file}: по умолчанию фото можно добавлять`);
      try {
        config.setCanUploadPhotos(0);
        assert.equal(config.CAN_UPLOAD_PHOTOS, false);
        config.setCanUploadPhotos('yes');
        assert.equal(config.CAN_UPLOAD_PHOTOS, true, 'приводится к boolean');
      } finally {
        config.setCanUploadPhotos(true);
      }
    }
  });

  it('CAN_UPLOAD_PHOTOS: null — право ещё не известно; onCanUploadChange сообщает о каждой смене', async () => {
    for (const file of [path.join(PUBLIC_DIR, 'js', 'config.js'), path.join(DEMO_DIR, 'config.js')]) {
      const config = await load(file);
      const seen = [];
      const off = config.onCanUploadChange((value) => seen.push(value));
      try {
        config.setCanUploadPhotos(null);
        assert.equal(config.CAN_UPLOAD_PHOTOS, null, `${file}: null не приводится к false`);
        config.setCanUploadPhotos(null); // без изменения — без уведомления
        config.setCanUploadPhotos(false);
        config.setCanUploadPhotos(true);
        assert.deepEqual(seen, [null, false, true]);
        off();
        config.setCanUploadPhotos(false);
        assert.deepEqual(seen, [null, false, true], 'после отписки уведомлений нет');
      } finally {
        off();
        config.setCanUploadPhotos(true);
      }
    }
  });
});

describe('демо: тексты', () => {
  const dicts = async () => ({
    ru: (await load(path.join(PUBLIC_DIR, 'js', 'i18n', 'ru.js'))).default,
    kk: (await load(path.join(PUBLIC_DIR, 'js', 'i18n', 'kk.js'))).default,
  });

  it('каждый код ошибки «сервера» демо (demo/shim.js) переведён в ru и kk', async () => {
    const { ERROR_TEXT } = await load(path.join(DEMO_DIR, 'shim.js'));
    const { ru, kk } = await dicts();
    for (const [lang, dict] of [['ru', ru], ['kk', kk]]) {
      const missing = Object.keys(ERROR_TEXT).filter((code) => typeof dict[`errors.${code}`] !== 'string');
      assert.deepEqual(missing, [], `${lang}.js: нет errors.<code>`);
    }
  });

  it('полоса «Демо-версия» — заголовок и текст на обоих языках', async () => {
    const { ru, kk } = await dicts();
    assert.equal(
      `${ru['demo.title']} ${ru['demo.text']}`,
      'Демо-версия. Данные хранятся в Claude. PDF-отчёты, письма клиентам и вход для клиентов будут в полной версии на сервере.',
    );
    assert.equal(
      `${kk['demo.title']} ${kk['demo.text']}`,
      'Демо-нұсқа. Деректер Claude-та сақталады. PDF есептер, клиенттерге хаттар және клиенттердің кіруі сервердегі толық нұсқада болады.',
    );
  });
});

// Поддельный window.claude: база в памяти (форма как у базы артефакта) и ассеты с задержкой ответа.
function fakeClaude({ docs = {}, assets = 'yes', assetsDelayMs = 0 } = {}) {
  const state = new Map(Object.entries(docs));
  const writes = [];
  const snapOf = (path) => {
    const data = state.get(path);
    return { id: path.split('/')[1], exists: data !== undefined, data: () => data, metadata: { fromCache: false } };
  };
  const db = {
    collection(name) {
      return {
        onSnapshot(next) {
          setTimeout(() => {
            const list = [...state.keys()].filter((p) => p.split('/')[0] === name).map(snapOf);
            next({ docs: list, metadata: { fromCache: false } });
          }, 5);
          return () => {};
        },
      };
    },
    doc(path) {
      return {
        get: async () => snapOf(path),
        set: async (data) => {
          writes.push(`set ${path}`);
          state.set(path, JSON.parse(JSON.stringify(data)));
        },
        update: async (fields) => {
          writes.push(`update ${path}`);
          state.set(path, { ...state.get(path), ...fields });
        },
        delete: async () => {
          writes.push(`delete ${path}`);
          state.delete(path);
        },
      };
    },
  };
  const assetsApi = { upload: async () => ({ id: 'a1' }), delete: async () => {} };
  const claude = {
    use: async (name) => {
      if (name === 'db') return db;
      if (name === 'assets') {
        if (assetsDelayMs) await new Promise((r) => setTimeout(r, assetsDelayMs));
        return assets === 'yes' ? assetsApi : null;
      }
      return null;
    },
  };
  return { claude, state, writes };
}

describe('демо: хранилище в режиме artifact', () => {
  const PATCH_ME = (lang) => ({
    method: 'PATCH',
    path: '/api/auth/me',
    headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
    body: JSON.stringify({ lang }),
  });

  it('право загрузки фото: пока claude.use("assets") не ответил — null, потом сообщается подписчикам', async () => {
    const { initStore } = await load(path.join(DEMO_DIR, 'store.js'));
    const { claude } = fakeClaude({ assetsDelayMs: 200 });
    const store = await initStore({ claude });
    assert.equal(store.canUpload, null, 'страница не ждёт ответа об ассетах');
    const value = await new Promise((resolve) => store.onCanUploadChange(resolve));
    assert.equal(value, true);
    assert.equal(store.canUpload, true);

    const denied = await initStore({ claude: fakeClaude({ assets: 'no' }).claude });
    assert.equal(denied.canUpload, false, 'быстрый ответ null — права нет уже при запуске');
    const granted = await initStore({ claude: fakeClaude().claude });
    assert.equal(granted.canUpload, true, 'быстрый ответ — право известно уже при запуске');
  });

  it('язык владельца хранится в базе (prefs/owner): без localStorage переживает перезагрузку', async () => {
    const { initStore, PREFS_PATH } = await load(path.join(DEMO_DIR, 'store.js'));
    const { createApi } = await load(path.join(DEMO_DIR, 'shim.js'));
    const fake = fakeClaude();

    const store = await initStore({ claude: fake.claude });
    const api = createApi(store, { storage: null });
    assert.deepEqual(fake.writes, [], 'при загрузке ничего не пишется');
    const nav = String((globalThis.navigator && (navigator.languages?.[0] || navigator.language)) || '');
    const browser = nav.toLowerCase().startsWith('kk') ? 'kk' : 'ru';
    assert.equal(api.currentUser().lang, browser, 'ничего не сохранено — язык браузера');

    const res = await api.handle(PATCH_ME('kk'));
    assert.equal(res.status, 200);
    assert.equal(res.body.user.lang, 'kk');
    assert.deepEqual(fake.writes, [`set ${PREFS_PATH}`]);
    assert.equal(fake.state.get(PREFS_PATH).lang, 'kk');
    await api.handle(PATCH_ME('kk'));
    assert.equal(fake.writes.length, 1, 'тот же язык — без записи');

    // «Перезагрузка»: новое хранилище и новый «сервер» над той же базой, localStorage нет.
    const store2 = await initStore({ claude: fake.claude });
    const api2 = createApi(store2, { storage: null });
    assert.equal(api2.currentUser().lang, 'kk');
    assert.equal(fake.writes.length, 1, 'при загрузке ничего не пишется');
  });

  it('язык не сохранился в базе — ошибка, язык в профиле прежний', async () => {
    const { initStore } = await load(path.join(DEMO_DIR, 'store.js'));
    const { createApi } = await load(path.join(DEMO_DIR, 'shim.js'));
    const fake = fakeClaude({ docs: { 'prefs/owner': { lang: 'kk' } } });
    const store = await initStore({ claude: fake.claude });
    const api = createApi(store, { storage: null });
    assert.equal(api.currentUser().lang, 'kk');
    const db = await fake.claude.use('db');
    const realDoc = db.doc.bind(db);
    db.doc = (p) => ({ ...realDoc(p), set: async () => Promise.reject({ code: 'invalid_argument', message: 'rules' }) });
    const res = await api.handle(PATCH_ME('ru'));
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'storage_denied');
    assert.equal(api.currentUser().lang, 'kk');
  });
});
