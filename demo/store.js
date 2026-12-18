// Хранилище демо-версии кабинета (статическая страница-артефакт, без сервера).
// Один асинхронный интерфейс, два режима:
//  • artifact — база данных артефакта: claude.use("db"), коллекции objects, entries, clients,
//    attachments; один документ на элемент, id документа = String(числовой id).
//    Фото чеков — claude.use("assets"): в документе хранится только id ассета, картинка
//    отдаётся по "/_blob/<id>". Язык владельца — документ prefs/owner { lang } (localStorage
//    в песочнице артефакта бывает недоступен); читается один раз при запуске.
//  • local — проверка на своём компьютере (нет window.claude): localStorage "baspana-demo-v1"
//    (или память, если хранилище недоступно); при пустом хранилище один раз загружается
//    seed.json. Фото — Blob в памяти и URL.createObjectURL (до перезагрузки страницы).
//
// В режиме artifact НИЧЕГО не пишется при загрузке: пустой, кэшированный или не дождавшийся
// ответа снимок не значит «данных нет». Стартовые данные записываются в базу снаружи (db_write).

export const COLLECTIONS = ['clients', 'objects', 'entries', 'attachments'];
export const STORAGE_KEY = 'baspana-demo-v1';
export const DB_TIMEOUT_MS = 10_000;
export const PREFS_PATH = 'prefs/owner';
// Сколько ждать документ prefs/owner после загрузки коллекций (обычно он уже пришёл).
const PREFS_WAIT_MS = 1500;

const EPOCH = '1970-01-01T00:00:00.000Z';
const ID_RE = /^[1-9]\d{0,15}$/;
const ASSET_ID_RE = /^[A-Za-z0-9._~:@+-]{1,200}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// Картинка-заглушка для фото, которого уже нет (локальный режим после перезагрузки).
const MISSING_PHOTO =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="#F7EAEB"/>' +
      '<path d="M50 40h60v40H50z" fill="none" stroke="#A3464F" stroke-width="4"/><path d="M50 80l60-40" stroke="#A3464F" stroke-width="4"/></svg>',
  );

/** Ошибка хранилища. code: storage_denied | storage_full | storage_unavailable | storage_failed |
 *  db_unavailable | photo_upload_unavailable | photo_upload_failed */
export class StoreError extends Error {
  constructor(code, message = code, cause = undefined) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

// ---------------------------------------------------------------------------
// Числовые id: Date.now() * 1000 + 0…999. Безопасные целые, уникальны между устройствами
// (случайное начало внутри миллисекунды), растут на одном устройстве.

let lastMs = 0;
let seq = 0;

export function newId(now = Date.now()) {
  let ms = Math.max(Math.trunc(now), lastMs);
  if (ms === lastMs) {
    seq += 1;
    if (seq >= 1000) {
      ms += 1;
      seq = Math.floor(Math.random() * 500);
    }
  } else {
    seq = Math.floor(Math.random() * 500);
  }
  lastMs = ms;
  return ms * 1000 + seq;
}

// ---------------------------------------------------------------------------
// Документы из базы — недоверенные данные: приводим к ожидаемой форме, битые пропускаем.

function toId(value) {
  const s = String(value ?? '');
  if (!ID_RE.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

function idOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  return Number.isSafeInteger(value) && value > 0 ? value : toId(value);
}

const str = (value, max = 2000) => (typeof value === 'string' ? value.slice(0, max) : '');
const iso = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : EPOCH);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

function isCalendarDate(value) {
  const m = DATE_RE.exec(String(value ?? ''));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

const NORMALIZE = {
  clients(id, d) {
    const email = typeof d.email === 'string' && d.email.trim() ? d.email.trim().toLowerCase().slice(0, 254) : null;
    return {
      id,
      name: str(d.name, 100).trim() || '—',
      email,
      phone: str(d.phone, 30),
      lang: d.lang === 'kk' ? 'kk' : 'ru',
      notify: d.notify !== false,
      createdAt: iso(d.createdAt),
      updatedAt: iso(d.updatedAt ?? d.createdAt),
    };
  },
  objects(id, d) {
    return {
      id,
      title: str(d.title, 120).trim() || '—',
      address: str(d.address, 200),
      clientId: idOrNull(d.clientId),
      status: d.status === 'done' ? 'done' : 'active',
      createdAt: iso(d.createdAt),
      updatedAt: iso(d.updatedAt ?? d.createdAt),
    };
  },
  entries(id, d) {
    const objectId = idOrNull(d.objectId);
    const amount = d.amount;
    if (objectId === null) return null;
    if (d.kind !== 'income' && d.kind !== 'expense') return null;
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100_000_000_000) return null;
    if (!isCalendarDate(d.date)) return null;
    return {
      id,
      objectId,
      kind: d.kind,
      amount,
      date: d.date,
      description: str(d.description, 300).trim() || '—',
      createdAt: iso(d.createdAt),
      updatedAt: iso(d.updatedAt ?? d.createdAt),
    };
  },
  attachments(id, d) {
    const entryId = idOrNull(d.entryId);
    if (entryId === null || typeof d.assetId !== 'string' || !ASSET_ID_RE.test(d.assetId)) return null;
    return {
      id,
      entryId,
      assetId: d.assetId,
      size: count(d.size),
      width: count(d.width),
      height: count(d.height),
      createdAt: iso(d.createdAt),
    };
  },
};

/** Документ → элемент нужной формы или null (битый документ пропускается). */
export function normalize(collection, docId, data) {
  const fn = NORMALIZE[collection];
  const id = toId(docId);
  if (!fn || id === null || !data || typeof data !== 'object' || Array.isArray(data)) return null;
  return fn(id, data);
}

/** Элемент → тело документа (те же поля, id дублируется для удобства просмотра базы). */
export function toDoc(collection, item) {
  const doc = normalize(collection, item.id, item);
  if (!doc) throw new StoreError('storage_failed', `Некорректный документ ${collection}/${item.id}`);
  return { ...doc };
}

// ---------------------------------------------------------------------------
// Общая часть: кэш элементов по коллекциям.

function emptyCache() {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()]));
}

function assertCollection(name) {
  if (!COLLECTIONS.includes(name)) throw new StoreError('storage_failed', `Неизвестная коллекция ${name}`);
}

function makeStore({ mode, cache, backend }) {
  const listeners = { status: new Set(), upload: new Set() };
  const store = {
    mode,
    status: 'ready', // 'ready' | 'broken' (база перестала отвечать после загрузки)
    /** true — можно загружать фото, false — нельзя, null — ещё не известно (ответ не пришёл). */
    get canUpload() {
      return backend.canUpload();
    },
    /** Язык владельца, сохранённый в базе ('ru' | 'kk'), или null (не сохранён; режим local). */
    get ownerLang() {
      return backend.getOwnerLang();
    },
    /** Запомнить язык владельца (artifact — документ prefs/owner, запись только при изменении). */
    setOwnerLang: (lang) => backend.setOwnerLang(lang),
    newId: () => newId(),

    async all(collection) {
      assertCollection(collection);
      return [...cache[collection].values()].map((item) => ({ ...item }));
    },

    async get(collection, id) {
      assertCollection(collection);
      const item = cache[collection].get(Number(id));
      return item ? { ...item } : null;
    },

    /** Создать или полностью заменить документ. */
    async set(collection, item) {
      assertCollection(collection);
      const doc = toDoc(collection, item);
      await backend.set(collection, doc);
      cache[collection].set(doc.id, doc);
      backend.persist();
      return { ...doc };
    },

    /** Изменить часть полей существующего документа. */
    async update(collection, id, fields) {
      assertCollection(collection);
      const before = cache[collection].get(Number(id));
      if (!before) throw new StoreError('storage_failed', `Нет документа ${collection}/${id}`);
      const doc = toDoc(collection, { ...before, ...fields, id: before.id });
      const changed = {};
      for (const key of Object.keys(fields)) if (key !== 'id') changed[key] = doc[key];
      await backend.update(collection, doc.id, changed);
      cache[collection].set(doc.id, doc);
      backend.persist();
      return { ...doc };
    },

    async remove(collection, id) {
      assertCollection(collection);
      await backend.remove(collection, Number(id));
      cache[collection].delete(Number(id));
      backend.persist();
    },

    /** blob (image/jpeg) → { assetId } */
    uploadPhoto: (blob) => backend.uploadPhoto(blob),
    /** Удалить фото; ошибки не пробрасываются (как удаление файла на сервере). */
    deletePhoto: (assetId) => backend.deletePhoto(assetId),
    /** Адрес картинки для <img src>. */
    photoUrl: (assetId) => backend.photoUrl(assetId),

    onStatusChange(fn) {
      listeners.status.add(fn);
      return () => listeners.status.delete(fn);
    },
    onCanUploadChange(fn) {
      listeners.upload.add(fn);
      return () => listeners.upload.delete(fn);
    },
    _emit(kind, value) {
      if (kind === 'status') store.status = value;
      for (const fn of [...listeners[kind]]) {
        try {
          fn(value);
        } catch (err) {
          console.error(err);
        }
      }
    },
  };
  return store;
}

// ---------------------------------------------------------------------------
// Режим artifact.

function dbErrorCode(err) {
  return err && typeof err.code === 'string' ? err.code : 'unavailable';
}

function toStoreError(err) {
  if (err instanceof StoreError) return err;
  const code = dbErrorCode(err);
  if (code === 'quota_exceeded') return new StoreError('storage_full', err.message, err);
  // Запись ниже разрешённого уровня отклоняется как invalid_argument.
  if (code === 'invalid_argument' || code === 'transform_error') return new StoreError('storage_denied', err.message, err);
  if (code === 'resource_exhausted') return new StoreError('storage_failed', err.message, err);
  return new StoreError('storage_unavailable', err && err.message ? err.message : code, err);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Вызов базы: при `unavailable` — одна повторная попытка через короткую случайную паузу. */
async function withRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    if (dbErrorCode(err) !== 'unavailable') throw toStoreError(err);
    await sleep(300 + Math.random() * 700);
    try {
      return await fn();
    } catch (err2) {
      throw toStoreError(err2);
    }
  }
}

const langOrNull = (value) => (value === 'ru' || value === 'kk' ? value : null);

/** prefs — { lang, written }: язык владельца из документа prefs/owner (читает initArtifactStore). */
function createArtifactBackend({ db, getAssets, prefs }) {
  // Одна запись за раз в каждый документ: очередь обещаний по пути.
  const chains = new Map();
  function queue(path, fn) {
    const prev = chains.get(path) || Promise.resolve();
    const next = prev.then(
      () => withRetry(fn),
      () => withRetry(fn),
    );
    chains.set(path, next);
    const cleanup = () => {
      if (chains.get(path) === next) chains.delete(path);
    };
    next.then(cleanup, cleanup);
    return next;
  }
  return {
    canUpload() {
      const assets = getAssets();
      return assets === undefined ? null : Boolean(assets);
    },
    persist() {},
    getOwnerLang: () => langOrNull(prefs.lang),
    async setOwnerLang(lang) {
      const value = langOrNull(lang);
      if (!value || value === langOrNull(prefs.lang)) return;
      await queue(PREFS_PATH, () => db.doc(PREFS_PATH).set({ lang: value, updatedAt: new Date().toISOString() }));
      prefs.lang = value;
      prefs.written = true; // запоздавший ответ первого чтения его уже не перезапишет
    },
    set(collection, doc) {
      const path = `${collection}/${doc.id}`;
      return queue(path, () => db.doc(path).set(doc));
    },
    update(collection, id, fields) {
      const path = `${collection}/${id}`;
      return queue(path, () => db.doc(path).update(fields));
    },
    remove(collection, id) {
      const path = `${collection}/${id}`;
      return queue(path, () => db.doc(path).delete());
    },
    async uploadPhoto(blob) {
      const assets = getAssets();
      if (!assets) throw new StoreError('photo_upload_unavailable', 'Загрузка фото недоступна');
      let res;
      try {
        res = await assets.upload(blob);
      } catch (err) {
        throw new StoreError('photo_upload_failed', err && err.message ? String(err.message) : 'upload failed', err);
      }
      const id = res && typeof res.id === 'string' ? res.id : res && res.id != null ? String(res.id) : '';
      if (!ASSET_ID_RE.test(id)) throw new StoreError('photo_upload_failed', 'Некорректный ответ загрузки фото');
      return { assetId: id };
    },
    async deletePhoto(assetId) {
      const assets = getAssets();
      if (!assets || !ASSET_ID_RE.test(String(assetId))) return;
      try {
        await assets.delete(assetId);
      } catch (err) {
        console.warn('[демо] не удалось удалить фото', assetId, err && err.message);
      }
    },
    photoUrl(assetId) {
      return ASSET_ID_RE.test(String(assetId)) ? `/_blob/${encodeURIComponent(assetId)}` : MISSING_PHOTO;
    },
  };
}

/** Обещание с ожиданием: onSlow вызывается один раз, если ответа нет за ms; ожидание продолжается. */
function watchSlow(promise, ms, onSlow) {
  if (!onSlow) return promise;
  const timer = setTimeout(() => {
    try {
      onSlow();
    } catch (err) {
      console.error(err);
    }
  }, ms);
  return promise.finally(() => clearTimeout(timer));
}

async function initArtifactStore({ claude, timeoutMs, onSlow }) {
  let slowCalled = false;
  const slow = () => {
    if (slowCalled) return;
    slowCalled = true;
    if (onSlow) onSlow();
  };
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(0, deadline - Date.now());

  const dbPromise = Promise.resolve().then(() => claude.use('db'));
  const assetsPromise = Promise.resolve()
    .then(() => claude.use('assets'))
    .catch(() => null);

  const db = await watchSlow(dbPromise, left(), slow);
  if (!db) throw new StoreError('db_unavailable', 'База данных недоступна в этом окне');

  // Язык владельца: один раз читаем prefs/owner, параллельно с коллекциями. Ошибка или нет
  // документа — язык не сохранён (тогда — язык браузера); при загрузке ничего не пишется.
  const prefs = { lang: null, written: false };
  const prefsPromise = Promise.resolve()
    .then(() => db.doc(PREFS_PATH).get())
    .then((snap) => {
      const data = snap && snap.exists && typeof snap.data === 'function' ? snap.data() : null;
      if (data && typeof data === 'object' && !prefs.written) prefs.lang = langOrNull(data.lang);
    })
    .catch((err) => console.warn('[демо] не удалось прочитать язык владельца:', err && (err.code || err.message)));

  // Все четыре коллекции — подписками (по одной на коллекцию, на всё время работы страницы).
  // Готово, когда каждая хотя бы раз пришла подтверждённой сервером (fromCache: false).
  const cache = emptyCache();
  // Ответ claude.use("assets"): undefined — ещё не пришёл, null — права загрузки нет.
  let assets;
  const backend = createArtifactBackend({ db, getAssets: () => assets, prefs });
  const store = makeStore({ mode: 'artifact', cache, backend });

  const confirmed = new Set();
  let ready = false;
  await watchSlow(
    new Promise((resolve, reject) => {
      for (const name of COLLECTIONS) {
        db.collection(name).onSnapshot(
          (snap) => {
            const map = new Map();
            for (const doc of snap.docs) {
              if (!doc.exists) continue;
              const item = normalize(name, doc.id, doc.data());
              if (item) map.set(item.id, item);
              else console.warn(`[демо] пропущен некорректный документ ${name}/${doc.id}`);
            }
            cache[name] = map;
            if (!snap.metadata || !snap.metadata.fromCache) confirmed.add(name);
            if (!ready && confirmed.size === COLLECTIONS.length) {
              ready = true;
              resolve();
            }
          },
          (err) => {
            const error = toStoreError(err);
            if (!ready) reject(new StoreError('db_unavailable', error.message, err));
            else store._emit('status', 'broken');
          },
        );
      }
    }),
    left(),
    slow,
  );

  // Ассеты: null — у человека нет права загрузки (тогда фото только показываются).
  // Ответа не ждём: пока его нет, право «ещё не известно» (canUpload === null), а когда он придёт,
  // подписчики onCanUploadChange узнают об этом (открытое окно записи покажет кнопку или подсказку).
  assetsPromise.then((value) => {
    const before = store.canUpload;
    assets = value || null;
    if (store.canUpload !== before) store._emit('upload', store.canUpload);
  });
  // Язык владельца обычно уже прочитан; если нет — ждём недолго, потом язык браузера.
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, PREFS_WAIT_MS);
    prefsPromise.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
  // Пауза в один такт: уже пришедший ответ об ассетах применяется до запуска приложения.
  await sleep(0);

  return store;
}

// ---------------------------------------------------------------------------
// Режим local.

function defaultStorage() {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return null;
    storage.getItem(STORAGE_KEY); // в песочнице может бросить SecurityError
    return storage;
  } catch {
    return null;
  }
}

async function defaultLoadSeed() {
  const url = new URL('./seed.json', import.meta.url);
  // Node (проверки без браузера): fetch не читает file:, а JSON-модуль — читает.
  if (url.protocol === 'file:') return (await import(url.href, { with: { type: 'json' } })).default;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new StoreError('storage_failed', `seed.json: HTTP ${res.status}`);
  return res.json();
}

function fillCache(cache, data) {
  for (const name of COLLECTIONS) {
    const list = data && Array.isArray(data[name]) ? data[name] : [];
    const map = new Map();
    for (const raw of list) {
      const item = raw && typeof raw === 'object' ? normalize(name, raw.id, raw) : null;
      if (item) map.set(item.id, item);
    }
    cache[name] = map;
  }
}

function snapshotCache(cache) {
  const out = { version: 1 };
  for (const name of COLLECTIONS) out[name] = [...cache[name].values()];
  return out;
}

async function initLocalStore({ storage, loadSeed }) {
  const cache = emptyCache();
  let persistTo = storage;
  let raw = null;
  if (persistTo) {
    try {
      raw = persistTo.getItem(STORAGE_KEY);
    } catch {
      persistTo = null;
    }
  }
  let parsed = null;
  if (raw !== null && raw !== undefined) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      console.warn('[демо] данные в localStorage повреждены — работаем в памяти, не перезаписывая их');
      persistTo = null;
    }
  }
  if (parsed) {
    fillCache(cache, parsed);
  } else {
    // Хранилище пустое (или недоступно) — стартовые данные, один раз.
    fillCache(cache, await loadSeed());
  }

  const photos = new Map(); // assetId → { blob, url }
  let photoSeq = 0;
  const backend = {
    canUpload: () => true,
    // Язык в режиме local хранит shim.js (localStorage).
    getOwnerLang: () => null,
    async setOwnerLang() {},
    persist() {
      if (!persistTo) return;
      try {
        persistTo.setItem(STORAGE_KEY, JSON.stringify(snapshotCache(cache)));
      } catch (err) {
        console.warn('[демо] localStorage недоступен — данные только до перезагрузки', err && err.message);
        persistTo = null;
      }
    },
    async set() {},
    async update() {},
    async remove() {},
    async uploadPhoto(blob) {
      photoSeq += 1;
      const assetId = `local-${Date.now().toString(36)}-${photoSeq}`;
      const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : '';
      photos.set(assetId, { blob, url });
      return { assetId };
    },
    async deletePhoto(assetId) {
      const photo = photos.get(assetId);
      if (!photo) return;
      photos.delete(assetId);
      if (photo.url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(photo.url);
    },
    photoUrl(assetId) {
      const photo = photos.get(assetId);
      return photo && photo.url ? photo.url : MISSING_PHOTO;
    },
  };
  const store = makeStore({ mode: 'local', cache, backend });
  if (!parsed) backend.persist(); // запомнить стартовые данные, чтобы не загружать их снова
  return store;
}

// ---------------------------------------------------------------------------

/**
 * initStore({ claude?, storage?, loadSeed?, timeoutMs?, onSlow? }) → store
 *  claude   — объект window.claude (по умолчанию globalThis.claude). Есть → режим artifact,
 *             нет → режим local.
 *  storage  — для local: объект с getItem/setItem (по умолчанию localStorage, если доступен).
 *  loadSeed — для local: () => Promise<seed> (по умолчанию fetch seed.json рядом с этим файлом).
 *  onSlow   — вызывается один раз, если база не ответила за timeoutMs; ожидание продолжается.
 * Ошибка: StoreError('db_unavailable') — база в этом окне недоступна (use("db") вернул null
 * или подписка завершилась ошибкой до загрузки).
 */
export async function initStore({
  claude = globalThis.claude,
  storage,
  loadSeed = defaultLoadSeed,
  timeoutMs = DB_TIMEOUT_MS,
  onSlow,
} = {}) {
  if (claude && typeof claude.use === 'function') {
    return initArtifactStore({ claude, timeoutMs, onSlow });
  }
  return initLocalStore({ storage: storage === undefined ? defaultStorage() : storage, loadSeed });
}
