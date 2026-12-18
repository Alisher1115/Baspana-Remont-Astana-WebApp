// Общие константы интерфейса. Тексты — только в i18n/ru.js и i18n/kk.js.
export const BRAND_NAME = 'Baspana Remont Astana';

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
