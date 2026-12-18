// Общие константы интерфейса — демо-версия (замена public/js/config.js при сборке
// scripts/build-demo.js). Экспорты те же, что у public/js/config.js, плюс DEMO и права на фото.
// Пути к картинкам относительные: страница-артефакт отдаёт свои файлы не от корня сайта.
export const BRAND_NAME = 'Baspana Remont Astana';

// Демо-версия: статическая страница без сервера (вход, письма, приглашения, PDF недоступны).
export const DEMO = true;

// Провайдер входа (SPEC §5.1): только Google. В демо вход не используется.
export const PROVIDERS = {
  google: { name: 'Google', icon: 'img/google.svg', labelKey: 'login.google' },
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

// Можно ли добавлять фото чеков. В демо загрузка доступна только тем, кому страница
// выдала право загрузки (claude.use("assets") не null); остальные видят уже приложенные фото.
// Живая привязка ES-модуля: boot.js выставляет значение до запуска приложения
// (и меняет, если право пришло позже) — читать при отрисовке, не копировать при импорте.
export let CAN_UPLOAD_PHOTOS = true;

export function setCanUploadPhotos(value) {
  CAN_UPLOAD_PHOTOS = Boolean(value);
}
