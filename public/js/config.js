// Общие константы интерфейса. Тексты — только в i18n/ru.js и i18n/kk.js.
// Набор экспортов — такой же, как у demo/config.js (замена при сборке демо; проверяет scripts/build-demo.js).
export const BRAND_NAME = 'Baspana Remont Astana';

// Демо-версия: статическая страница-артефакт без сервера (scripts/build-demo.js подставляет
// demo/config.js с DEMO = true). Здесь — настоящий кабинет на сервере.
export const DEMO = false;

// Провайдер входа (SPEC §5.1): только Google.
export const PROVIDERS = {
  google: { name: 'Google', icon: '/img/google.svg', labelKey: 'login.google' },
};

// Ограничения полей — как в SPEC §3 и §6.
export const MAX_AMOUNT = 100_000_000_000;
export const TITLE_MAX = 120;
export const ADDRESS_MAX = 200;
export const DESCRIPTION_MAX = 300;
export const NAME_MAX = 100;
export const PHONE_MAX = 30;
export const EMAIL_MAX = 254;

// Фото чеков (SPEC §7).
export const PHOTO_LIMIT = 10;
export const PHOTO_MAX_SIDE = 1600;
export const PHOTO_QUALITY = 0.82;

// Можно ли добавлять и убирать фото чеков. В кабинете на сервере — всегда можно (true);
// в демо значение меняет demo/boot.js (право загрузки в артефакте): true — можно, false — нельзя,
// null — ещё не известно (ответ о праве не пришёл). Живая привязка ES-модуля: читать при отрисовке,
// не копировать в переменную при импорте; открытые окна узнают о смене через onCanUploadChange.
export let CAN_UPLOAD_PHOTOS = true;

const uploadListeners = new Set();

export function setCanUploadPhotos(value) {
  const next = value === null ? null : Boolean(value);
  if (next === CAN_UPLOAD_PHOTOS) return;
  CAN_UPLOAD_PHOTOS = next;
  for (const fn of [...uploadListeners]) {
    try {
      fn(next);
    } catch (err) {
      console.error(err);
    }
  }
}

/** Подписка на смену CAN_UPLOAD_PHOTOS. Возвращает функцию отписки. */
export function onCanUploadChange(fn) {
  uploadListeners.add(fn);
  return () => uploadListeners.delete(fn);
}
