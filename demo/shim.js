// «Сервер» демо-версии внутри страницы: обёртка window.fetch отвечает на /api/* по SPEC §6
// из хранилища store.js; остальные запросы уходят в настоящий fetch.
// Один вошедший пользователь — владелец «Азина» (admin). Входа, писем, приглашений, PDF нет:
// такие пути отвечают 400 { code: 'demo_unavailable' }.
// Логика — обычные функции (createApi), их можно проверять в Node без браузера.
import { StoreError } from './store.js';

export const LANG_KEY = 'baspana-demo-lang';
export const MAX_AMOUNT = 100_000_000_000;
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const PHOTO_LIMIT = 10;
export const JSON_LIMIT = 64 * 1024;

const ADMIN_ID = 1;
const ADMIN_NAME = 'Азина';
const DELETE_CONCURRENCY = 4;

// Запасные тексты (как server/http.js): интерфейс переводит ошибку по code, error — если перевода нет.
export const ERROR_TEXT = {
  unauthorized: 'Войдите в систему',
  forbidden: 'Недостаточно прав',
  csrf: 'Запрос отклонён',
  not_found: 'Не найдено',
  bad_json: 'Некорректный запрос',
  too_large: 'Слишком большой запрос',
  title_invalid: 'Укажите название объекта — до 120 символов',
  address_invalid: 'Адрес — не больше 200 символов',
  client_invalid: 'Выберите клиента из списка',
  status_invalid: 'Выберите статус: в работе или завершён',
  kind_invalid: 'Выберите: доход или расход',
  amount_invalid: 'Укажите сумму целым числом тенге',
  date_invalid: 'Укажите правильную дату',
  description_invalid: 'Заполните описание — до 300 символов',
  name_invalid: 'Укажите имя — до 100 символов',
  email_invalid: 'Проверьте почту — например, name@gmail.com',
  phone_invalid: 'Телефон — не больше 30 символов',
  lang_invalid: 'Выберите язык: русский или казахский',
  notify_invalid: 'Укажите, отправлять ли письма',
  email_taken: 'Эта почта уже есть у другого пользователя',
  photo_invalid: 'Не удалось прочитать фото. Нужен файл JPG.',
  photo_too_large: 'Фото больше 8 МБ',
  photo_limit: 'У записи уже 10 фото — больше добавить нельзя',
  invite_invalid: 'Ссылка для входа недействительна или устарела',
  internal: 'Внутренняя ошибка',
  demo_unavailable: 'В демо-версии недоступно',
  storage_denied: 'Не удалось сохранить: нет прав на изменение данных.',
  storage_full: 'Не удалось сохранить: база данных заполнена. Удалите ненужные записи или фото.',
  storage_unavailable: 'Не удалось сохранить: нет связи с базой данных. Попробуйте ещё раз.',
  storage_failed: 'Не удалось сохранить. Попробуйте ещё раз.',
  photo_upload_unavailable: 'Добавлять фото может только редактор этой страницы.',
  photo_upload_failed: 'Не удалось загрузить фото. Попробуйте ещё раз.',
};

const STORE_STATUS = {
  storage_denied: 403,
  storage_full: 507,
  storage_unavailable: 503,
  storage_failed: 503,
  photo_upload_unavailable: 403,
  photo_upload_failed: 503,
  db_unavailable: 503,
};

/** Ошибка ответа API: { code, error, field? } со статусом status. */
export class HttpError extends Error {
  constructor(status, code, { field, message } = {}) {
    super(message || ERROR_TEXT[code] || ERROR_TEXT.internal);
    this.status = status;
    this.code = code;
    if (field) this.field = field;
  }
}

const notFound = () => new HttpError(404, 'not_found');
const invalid = (code, field, message) => new HttpError(400, code, { field, message });
const demoUnavailable = () => new HttpError(400, 'demo_unavailable');

// ---------------------------------------------------------------------------
// Валидация (SPEC §3, §6) — как server/validate.js.

export function charLength(s) {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
}

function text(value, code, field) {
  if (value == null) return '';
  if (typeof value !== 'string') throw invalid(code, field);
  return value.trim();
}

export function has(body, key) {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
}

export function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export const v = {
  amount(value) {
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_AMOUNT) throw invalid('amount_invalid', 'amount');
    return value;
  },
  date(value) {
    if (!isValidDate(value)) throw invalid('date_invalid', 'date');
    return value;
  },
  kind(value) {
    if (value !== 'income' && value !== 'expense') throw invalid('kind_invalid', 'kind');
    return value;
  },
  description(value) {
    const s = text(value, 'description_invalid', 'description');
    if (!s || charLength(s) > 300) throw invalid('description_invalid', 'description');
    return s;
  },
  title(value) {
    const s = text(value, 'title_invalid', 'title');
    if (!s || charLength(s) > 120) throw invalid('title_invalid', 'title');
    return s;
  },
  address(value) {
    const s = text(value, 'address_invalid', 'address');
    if (charLength(s) > 200) throw invalid('address_invalid', 'address');
    return s;
  },
  status(value) {
    if (value !== 'active' && value !== 'done') throw invalid('status_invalid', 'status');
    return value;
  },
  clientIdShape(value) {
    if (value === null) return null;
    if (!Number.isSafeInteger(value) || value < 1) throw invalid('client_invalid', 'clientId');
    return value;
  },
  name(value) {
    const s = text(value, 'name_invalid', 'name');
    if (!s || charLength(s) > 100) throw invalid('name_invalid', 'name');
    return s;
  },
  email(value) {
    if (value == null) return null;
    if (typeof value !== 'string') throw invalid('email_invalid', 'email');
    const s = value.trim().toLowerCase();
    if (!s) return null;
    if (s.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw invalid('email_invalid', 'email');
    return s;
  },
  phone(value) {
    const s = text(value, 'phone_invalid', 'phone');
    if (charLength(s) > 30) throw invalid('phone_invalid', 'phone');
    return s;
  },
  lang(value) {
    if (value !== 'ru' && value !== 'kk') throw invalid('lang_invalid', 'lang');
    return value;
  },
  notify(value) {
    if (typeof value !== 'boolean') throw invalid('notify_invalid', 'notify');
    return value;
  },
};

// ---------------------------------------------------------------------------
// JPEG: сигнатура FF D8 FF и размеры из маркера SOF0/SOF1/SOF2 (как server/attachments.js).

const STANDALONE = new Set([0x01, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9]);
const SOF = new Set([0xc0, 0xc1, 0xc2]);

/** Uint8Array → { width, height } или null. */
export function parseJpeg(buf) {
  if (!(buf instanceof Uint8Array) || buf.length < 4) return null;
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  const u16 = (i) => (buf[i] << 8) | buf[i + 1];
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    while (i < buf.length && buf[i] === 0xff) i += 1;
    if (i >= buf.length) return null;
    const marker = buf[i];
    i += 1;
    if (STANDALONE.has(marker)) {
      if (marker === 0xd9) return null;
      continue;
    }
    if (i + 2 > buf.length) return null;
    const length = u16(i);
    if (length < 2 || i + length > buf.length) return null;
    if (SOF.has(marker)) {
      if (length < 8) return null;
      const height = u16(i + 3);
      const width = u16(i + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (marker === 0xda) return null;
    i += length;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Язык владельца (PATCH /api/auth/me {lang}). В режиме artifact главное — документ базы
// (store.ownerLang / store.setOwnerLang: localStorage в песочнице артефакта бывает недоступен);
// здесь — localStorage, иначе память. Ничего не сохранено — язык браузера (kk…), иначе ru.

function browserLang() {
  const nav =
    typeof navigator === 'object' && navigator
      ? (navigator.languages && navigator.languages[0]) || navigator.language || ''
      : '';
  return String(nav).toLowerCase().startsWith('kk') ? 'kk' : 'ru';
}

function langStorage(storage) {
  let memory = null;
  return {
    get() {
      try {
        const value = storage ? storage.getItem(LANG_KEY) : memory;
        return value === 'kk' || value === 'ru' ? value : null;
      } catch {
        return memory;
      }
    },
    set(value) {
      memory = value;
      try {
        if (storage) storage.setItem(LANG_KEY, value);
      } catch {
        // хранилище недоступно — язык живёт до перезагрузки
      }
    },
  };
}

function defaultStorage() {
  try {
    const s = globalThis.localStorage;
    if (s) s.getItem(LANG_KEY);
    return s || null;
  } catch {
    return null;
  }
}

/** Выполнить задачи не более чем по limit одновременно; ошибки только в лог. */
async function runLimited(tasks, limit = DELETE_CONCURRENCY) {
  let next = 0;
  async function worker() {
    while (next < tasks.length) {
      const task = tasks[next];
      next += 1;
      try {
        await task();
      } catch (err) {
        console.warn('[демо] не удалось удалить связанные данные:', err && err.message);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

const collator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

// ---------------------------------------------------------------------------

/**
 * createApi(store, { now?, storage? }) → { handle(request), currentUser() }
 * request = { method, path, headers?: Headers|object, body?: string|Blob|ArrayBuffer|Uint8Array|null }
 * handle → Promise<{ status, body }>; body — объект для JSON или null (204).
 */
export function createApi(store, { now = () => new Date(), storage = defaultStorage() } = {}) {
  const lang = langStorage(storage);
  const nowIso = () => now().toISOString();

  function currentUser() {
    const saved = store.ownerLang === 'ru' || store.ownerLang === 'kk' ? store.ownerLang : null;
    return {
      id: ADMIN_ID,
      name: ADMIN_NAME,
      email: null,
      role: 'admin',
      lang: saved || lang.get() || browserLang(),
      notify: true,
    };
  }

  // ---------- выборки ----------
  function totalsOf(entries) {
    let income = 0;
    let expense = 0;
    for (const e of entries) {
      if (e.kind === 'income') income += e.amount;
      else expense += e.amount;
    }
    return { income, expense, balance: income - expense };
  }

  function summaryOf(object, entries, clientById) {
    const own = entries.filter((e) => e.objectId === object.id);
    let last = null;
    for (const e of own) if (last === null || e.date > last) last = e.date;
    const client = object.clientId != null ? clientById.get(object.clientId) : null;
    return {
      id: object.id,
      title: object.title,
      address: object.address,
      status: object.status,
      client: client ? { id: client.id, name: client.name } : null,
      totals: totalsOf(own),
      entriesCount: own.length,
      lastEntryDate: last,
      unseenCount: 0,
      createdAt: object.createdAt,
      updatedAt: object.updatedAt,
    };
  }

  async function loadAll() {
    const [objects, entries, clients, attachments] = await Promise.all([
      store.all('objects'),
      store.all('entries'),
      store.all('clients'),
      store.all('attachments'),
    ]);
    return { objects, entries, clients, attachments, clientById: new Map(clients.map((c) => [c.id, c])) };
  }

  async function objectSummary(id) {
    const { objects, entries, clientById } = await loadAll();
    const object = objects.find((o) => o.id === id);
    return object ? summaryOf(object, entries, clientById) : null;
  }

  async function objectTotals(objectId) {
    const entries = await store.all('entries');
    return totalsOf(entries.filter((e) => e.objectId === objectId));
  }

  function attachmentJson(a) {
    return {
      id: a.id,
      entryId: a.entryId,
      size: a.size,
      width: a.width,
      height: a.height,
      url: store.photoUrl(a.assetId),
      createdAt: a.createdAt,
    };
  }

  function entryJson(e, attachments) {
    return {
      id: e.id,
      objectId: e.objectId,
      kind: e.kind,
      amount: e.amount,
      date: e.date,
      description: e.description,
      attachments: attachments
        .filter((a) => a.entryId === e.id)
        .sort((a, b) => a.id - b.id)
        .map(attachmentJson),
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    };
  }

  async function loadEntryJson(id) {
    const [entry, attachments] = await Promise.all([store.get('entries', id), store.all('attachments')]);
    return entry ? entryJson(entry, attachments) : null;
  }

  function clientJson(c, objects) {
    return {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      lang: c.lang,
      notify: c.notify,
      notifyEmail: c.email,
      objectsCount: objects.filter((o) => o.clientId === c.id).length,
      identities: [],
      invite: null,
      lastLogin: null,
      activeSessions: 0,
      createdAt: c.createdAt,
    };
  }

  async function getClientJson(id) {
    const [client, objects] = await Promise.all([store.get('clients', id), store.all('objects')]);
    return client ? clientJson(client, objects) : null;
  }

  async function requireObject(id) {
    const object = await store.get('objects', id);
    if (!object) throw notFound();
    return object;
  }

  async function requireEntry(id) {
    const entry = await store.get('entries', id);
    if (!entry) throw notFound();
    return entry;
  }

  async function requireClient(id) {
    const client = await store.get('clients', id);
    if (!client) throw notFound();
    return client;
  }

  async function checkClientId(value) {
    const id = v.clientIdShape(value);
    if (id === null) return null;
    if (!(await store.get('clients', id))) throw invalid('client_invalid', 'clientId');
    return id;
  }

  async function assertEmailUnique(email, exceptId = null) {
    if (!email) return;
    const clients = await store.all('clients');
    if (clients.some((c) => c.email === email && c.id !== exceptId)) {
      throw new HttpError(409, 'email_taken', { field: 'email' });
    }
  }

  /** Отметка времени изменения у объекта/записи; не критично — ошибки только в лог. */
  async function touch(collection, id, at) {
    try {
      if (await store.get(collection, id)) await store.update(collection, id, { updatedAt: at });
    } catch (err) {
      console.warn('[демо] не удалось обновить время изменения', collection, id, err && err.message);
    }
  }

  async function removeAttachments(list) {
    await runLimited(
      list.map((a) => async () => {
        await store.remove('attachments', a.id);
        await store.deletePhoto(a.assetId);
      }),
    );
  }

  // ---------- обработчики ----------
  const routes = [];
  const route = (method, re, handler, { raw = false } = {}) => routes.push({ method, re, handler, raw });
  const json = (status, body) => ({ status, body });
  const noContent = () => ({ status: 204, body: null });
  const num = (s) => Number(s);

  // Вход и профиль
  route('GET', /^\/api\/auth\/providers$/, () => json(200, { providers: [], devLogin: false }));
  route('GET', /^\/api\/auth\/me$/, () => json(200, { user: currentUser() }));
  route('PATCH', /^\/api\/auth\/me$/, async ({ body }) => {
    // notify меняет только клиент — у владельца поле игнорируется (SPEC §6).
    if (has(body, 'lang')) {
      const value = v.lang(body.lang);
      // Сначала база (artifact): не сохранилось — ошибка, язык в профиле прежний.
      if (typeof store.setOwnerLang === 'function') await store.setOwnerLang(value);
      lang.set(value);
    }
    return json(200, { user: currentUser() });
  });
  route('POST', /^\/api\/auth\/logout$/, () => noContent());
  route('GET', /^\/api\/auth\/dev-users$/, () => {
    throw notFound();
  });
  route('POST', /^\/api\/auth\/dev-login$/, () => {
    throw notFound();
  });
  route('GET', /^\/api\/invites\/([^/]+)$/, () =>
    json(404, { valid: false, code: 'invite_invalid', error: ERROR_TEXT.invite_invalid }),
  );
  route('POST', /^\/api\/invites\/([^/]+)\/login$/, () =>
    json(404, { valid: false, code: 'invite_invalid', error: ERROR_TEXT.invite_invalid }),
  );

  // Объекты
  route('GET', /^\/api\/objects$/, async () => {
    const { objects, entries, clientById } = await loadAll();
    const list = objects.map((o) => summaryOf(o, entries, clientById));
    const key = (o) => o.lastEntryDate || String(o.createdAt).slice(0, 10);
    list.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
      const ka = key(a);
      const kb = key(b);
      if (ka !== kb) return ka < kb ? 1 : -1;
      return b.id - a.id;
    });
    return json(200, { objects: list });
  });

  route('POST', /^\/api\/objects$/, async ({ body }) => {
    const data = {
      title: v.title(body.title),
      address: v.address(body.address),
      clientId: has(body, 'clientId') ? await checkClientId(body.clientId) : null,
      status: has(body, 'status') ? v.status(body.status) : 'active',
    };
    const at = nowIso();
    const object = await store.set('objects', { id: store.newId(), ...data, createdAt: at, updatedAt: at });
    return json(201, { object: await objectSummary(object.id) });
  });

  route('GET', /^\/api\/objects\/(\d+)$/, async ({ params }) => {
    const id = num(params[0]);
    const { objects, entries, attachments, clientById } = await loadAll();
    const object = objects.find((o) => o.id === id);
    if (!object) throw notFound();
    const own = entries
      .filter((e) => e.objectId === id)
      .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1))
      .map((e) => entryJson(e, attachments));
    return json(200, { object: summaryOf(object, entries, clientById), entries: own, seenAt: null });
  });

  route('PATCH', /^\/api\/objects\/(\d+)$/, async ({ params, body }) => {
    const id = num(params[0]);
    await requireObject(id);
    const fields = {};
    if (has(body, 'title')) fields.title = v.title(body.title);
    if (has(body, 'address')) fields.address = v.address(body.address);
    if (has(body, 'clientId')) fields.clientId = await checkClientId(body.clientId);
    if (has(body, 'status')) fields.status = v.status(body.status);
    if (Object.keys(fields).length) await store.update('objects', id, { ...fields, updatedAt: nowIso() });
    return json(200, { object: await objectSummary(id) });
  });

  // Удаление объекта: сам объект, затем его записи, фото (и ассеты).
  route('DELETE', /^\/api\/objects\/(\d+)$/, async ({ params }) => {
    const id = num(params[0]);
    await requireObject(id);
    const { entries, attachments } = await loadAll();
    const own = entries.filter((e) => e.objectId === id);
    const ownIds = new Set(own.map((e) => e.id));
    const photos = attachments.filter((a) => ownIds.has(a.entryId));
    await store.remove('objects', id);
    await removeAttachments(photos);
    await runLimited(own.map((e) => () => store.remove('entries', e.id)));
    return noContent();
  });

  route('GET', /^\/api\/objects\/(\d+)\/report\.pdf$/, async ({ params }) => {
    await requireObject(num(params[0]));
    throw demoUnavailable();
  });

  // Записи
  route('POST', /^\/api\/objects\/(\d+)\/entries$/, async ({ params, body }) => {
    const objectId = num(params[0]);
    await requireObject(objectId);
    const data = {
      kind: v.kind(body.kind),
      amount: v.amount(body.amount),
      date: v.date(body.date),
      description: v.description(body.description),
    };
    const at = nowIso();
    const entry = await store.set('entries', { id: store.newId(), objectId, ...data, createdAt: at, updatedAt: at });
    await touch('objects', objectId, at);
    return json(201, { entry: entryJson(entry, []), totals: await objectTotals(objectId) });
  });

  route('PATCH', /^\/api\/entries\/(\d+)$/, async ({ params, body }) => {
    const id = num(params[0]);
    const existing = await requireEntry(id);
    const next = {
      kind: has(body, 'kind') ? v.kind(body.kind) : existing.kind,
      amount: has(body, 'amount') ? v.amount(body.amount) : existing.amount,
      date: has(body, 'date') ? v.date(body.date) : existing.date,
      description: has(body, 'description') ? v.description(body.description) : existing.description,
    };
    const changed =
      next.kind !== existing.kind ||
      next.amount !== existing.amount ||
      next.date !== existing.date ||
      next.description !== existing.description;
    if (changed) {
      const at = nowIso();
      await store.update('entries', id, { ...next, updatedAt: at });
      await touch('objects', existing.objectId, at);
    }
    return json(200, { entry: await loadEntryJson(id), totals: await objectTotals(existing.objectId) });
  });

  route('DELETE', /^\/api\/entries\/(\d+)$/, async ({ params }) => {
    const id = num(params[0]);
    const existing = await requireEntry(id);
    const photos = (await store.all('attachments')).filter((a) => a.entryId === id);
    await store.remove('entries', id);
    await removeAttachments(photos);
    await touch('objects', existing.objectId, nowIso());
    return json(200, { totals: await objectTotals(existing.objectId) });
  });

  // Фото чеков (SPEC §7): сырые байты JPEG ≤ 8 МБ, не больше 10 у записи.
  route(
    'POST',
    /^\/api\/entries\/(\d+)\/attachments$/,
    async ({ params, body }) => {
      const entryId = num(params[0]);
      const entry = await requireEntry(entryId);
      const countFor = async () => (await store.all('attachments')).filter((a) => a.entryId === entryId).length;
      if ((await countFor()) >= PHOTO_LIMIT) throw new HttpError(400, 'photo_limit');

      let bytes;
      if (body == null) bytes = new Uint8Array(0);
      else if (typeof Blob !== 'undefined' && body instanceof Blob) {
        if (body.size > PHOTO_MAX_BYTES) throw new HttpError(413, 'photo_too_large');
        bytes = new Uint8Array(await body.arrayBuffer());
      } else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
      else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      else throw new HttpError(400, 'photo_invalid');
      if (bytes.length > PHOTO_MAX_BYTES) throw new HttpError(413, 'photo_too_large');
      const size = parseJpeg(bytes);
      if (!bytes.length || !size) throw new HttpError(400, 'photo_invalid');

      const { assetId } = await store.uploadPhoto(new Blob([bytes], { type: 'image/jpeg' }));
      let attachment;
      try {
        // Запись могли удалить или дополнить фото, пока шла загрузка.
        if (!(await store.get('entries', entryId))) throw notFound();
        if ((await countFor()) >= PHOTO_LIMIT) throw new HttpError(400, 'photo_limit');
        attachment = await store.set('attachments', {
          id: store.newId(),
          entryId,
          assetId,
          size: bytes.length,
          width: size.width,
          height: size.height,
          createdAt: nowIso(),
        });
      } catch (err) {
        await store.deletePhoto(assetId);
        throw err;
      }
      await touch('entries', entryId, attachment.createdAt);
      await touch('objects', entry.objectId, attachment.createdAt);
      return json(201, { attachment: attachmentJson(attachment) });
    },
    { raw: true },
  );

  // Картинки отдаются по attachment.url (/_blob/<id> или blob:), через API — нет.
  route('GET', /^\/api\/attachments\/(\d+)$/, () => {
    throw notFound();
  });

  route('DELETE', /^\/api\/attachments\/(\d+)$/, async ({ params }) => {
    const id = num(params[0]);
    const attachment = await store.get('attachments', id);
    if (!attachment) throw notFound();
    await store.remove('attachments', id);
    await store.deletePhoto(attachment.assetId);
    return noContent();
  });

  // Клиенты (без входов и приглашений: identities [], invite null)
  route('GET', /^\/api\/clients$/, async () => {
    const [clients, objects] = await Promise.all([store.all('clients'), store.all('objects')]);
    const list = clients
      .map((c) => clientJson(c, objects))
      .sort((a, b) => collator.compare(a.name, b.name) || a.id - b.id);
    return json(200, { clients: list });
  });

  route('POST', /^\/api\/clients$/, async ({ body }) => {
    const data = {
      name: v.name(body.name),
      email: v.email(body.email),
      phone: v.phone(body.phone),
      lang: body.lang == null ? 'ru' : v.lang(body.lang),
      notify: body.notify == null ? true : v.notify(body.notify),
    };
    await assertEmailUnique(data.email);
    const at = nowIso();
    const client = await store.set('clients', { id: store.newId(), ...data, createdAt: at, updatedAt: at });
    // Ссылок-приглашений в демо нет.
    return json(201, { client: await getClientJson(client.id), invite: null });
  });

  route('PATCH', /^\/api\/clients\/(\d+)$/, async ({ params, body }) => {
    const id = num(params[0]);
    await requireClient(id);
    const fields = {};
    if (has(body, 'name')) fields.name = v.name(body.name);
    if (has(body, 'email')) fields.email = v.email(body.email);
    if (has(body, 'phone')) fields.phone = v.phone(body.phone);
    if (has(body, 'lang')) fields.lang = v.lang(body.lang);
    if (has(body, 'notify')) fields.notify = v.notify(body.notify);
    if (Object.keys(fields).length) {
      if (has(fields, 'email')) await assertEmailUnique(fields.email, id);
      await store.update('clients', id, { ...fields, updatedAt: nowIso() });
    }
    return json(200, { client: await getClientJson(id) });
  });

  // Объекты клиента остаются, client → null.
  route('DELETE', /^\/api\/clients\/(\d+)$/, async ({ params }) => {
    const id = num(params[0]);
    await requireClient(id);
    const objects = (await store.all('objects')).filter((o) => o.clientId === id);
    await store.remove('clients', id);
    const at = nowIso();
    await runLimited(objects.map((o) => () => store.update('objects', o.id, { clientId: null, updatedAt: at })));
    return noContent();
  });

  route('POST', /^\/api\/clients\/(\d+)\/invite$/, async ({ params }) => {
    await requireClient(num(params[0]));
    throw demoUnavailable();
  });

  route('DELETE', /^\/api\/clients\/(\d+)\/sessions$/, async ({ params }) => {
    await requireClient(num(params[0]));
    throw demoUnavailable();
  });

  route('DELETE', /^\/api\/clients\/(\d+)\/identities\/(\d+)$/, async ({ params }) => {
    await requireClient(num(params[0]));
    throw demoUnavailable();
  });

  // ---------- разбор запроса ----------
  async function readJson(body) {
    if (body == null) return {};
    let textBody;
    if (typeof body === 'string') textBody = body;
    else if (typeof Blob !== 'undefined' && body instanceof Blob) {
      if (body.size > JSON_LIMIT) throw new HttpError(413, 'too_large');
      textBody = await body.text();
    } else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      textBody = new TextDecoder().decode(body);
    } else textBody = String(body);
    if (new TextEncoder().encode(textBody).length > JSON_LIMIT) throw new HttpError(413, 'too_large');
    if (textBody === '') return {};
    let data;
    try {
      data = JSON.parse(textBody);
    } catch {
      throw new HttpError(400, 'bad_json');
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'bad_json');
    return data;
  }

  function headerOf(headers, name) {
    if (!headers) return null;
    if (typeof headers.get === 'function') return headers.get(name);
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? headers[key] : null;
  }

  function errorBody(err) {
    const body = { code: err.code, error: err.message || ERROR_TEXT[err.code] || ERROR_TEXT.internal };
    if (err.field) body.field = err.field;
    return body;
  }

  async function handle({ method = 'GET', path, headers = null, body = null }) {
    const m = String(method).toUpperCase();
    const pathname = String(path).split('?')[0].split('#')[0];
    try {
      const isRead = m === 'GET' || m === 'HEAD';
      // CSRF (SPEC §5.4): интерфейс всегда шлёт X-Requested-With: fetch.
      if (!isRead && headerOf(headers, 'X-Requested-With') !== 'fetch') throw new HttpError(403, 'csrf');
      const lookup = m === 'HEAD' ? 'GET' : m;
      let found = null;
      for (const r of routes) {
        if (r.method !== lookup) continue;
        const match = r.re.exec(pathname);
        if (match) {
          found = { route: r, params: match.slice(1) };
          break;
        }
      }
      if (!found) throw notFound();
      const parsed = isRead ? {} : found.route.raw ? body : await readJson(body);
      const result = await found.route.handler({ params: found.params, body: parsed });
      if (m === 'HEAD') return { status: result.status, body: null };
      return result;
    } catch (err) {
      if (err instanceof HttpError) return { status: err.status, body: errorBody(err) };
      if (err instanceof StoreError || (err && err.name === 'StoreError')) {
        const code = ERROR_TEXT[err.code] ? err.code : 'storage_failed';
        console.warn('[демо] ошибка хранилища:', err.code, err.message);
        return { status: STORE_STATUS[err.code] || 503, body: { code, error: ERROR_TEXT[code] } };
      }
      console.error('[демо] внутренняя ошибка', err);
      return { status: 500, body: { code: 'internal', error: ERROR_TEXT.internal } };
    }
  }

  return { handle, currentUser };
}

// ---------------------------------------------------------------------------
// Обёртка window.fetch.

function abortError() {
  return typeof DOMException === 'function'
    ? new DOMException('The operation was aborted.', 'AbortError')
    : Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) throw abortError();
}

/** Адрес страницы: в песочнице location.origin бывает "null", поэтому — от href. */
function pageUrl(target) {
  try {
    return new URL(target.location && target.location.href ? target.location.href : 'http://localhost/');
  } catch {
    return new URL('http://localhost/');
  }
}

export function toResponse({ status, body }) {
  const headers = { 'Cache-Control': 'no-store' };
  if (status === 204 || body == null) return new Response(null, { status, headers });
  headers['Content-Type'] = 'application/json; charset=utf-8';
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * installShim(store, { target?, now?, storage? }) → { api, uninstall() }
 * Запросы к /api/* этой же страницы (абсолютный путь или полный адрес) отвечает api.handle,
 * остальные уходят в исходный fetch.
 */
export function installShim(store, { target = globalThis, ...options } = {}) {
  const api = createApi(store, options);
  const original = typeof target.fetch === 'function' ? target.fetch.bind(target) : null;
  const RequestCtor = typeof Request === 'function' ? Request : null;

  async function demoFetch(input, init = {}) {
    const isRequest = RequestCtor && input instanceof RequestCtor;
    const page = pageUrl(target);
    let url;
    try {
      url = new URL(isRequest ? input.url : String(input), page.href);
    } catch {
      url = null;
    }
    if (!url || url.origin !== page.origin || !url.pathname.startsWith('/api/')) {
      if (!original) throw new TypeError('fetch is not available');
      return original(input, init);
    }
    const opts = init || {};
    const signal = opts.signal || (isRequest ? input.signal : undefined);
    throwIfAborted(signal);
    const method = String(opts.method || (isRequest ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(opts.headers || (isRequest ? input.headers : undefined));
    let body = opts.body;
    if (body === undefined && isRequest && method !== 'GET' && method !== 'HEAD') body = await input.blob();
    const result = await api.handle({ method, path: url.pathname, headers, body: body ?? null });
    throwIfAborted(signal);
    return toResponse(result);
  }

  target.fetch = demoFetch;
  return {
    api,
    uninstall() {
      if (target.fetch === demoFetch) target.fetch = original;
    },
  };
}
