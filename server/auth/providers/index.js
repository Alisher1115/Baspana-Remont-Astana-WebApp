// Реестр провайдеров входа: только Google (§5.2). Так их отдаёт /api/auth/providers.
import { google } from './google.js';

export const PROVIDER_LIST = [google];
export const PROVIDERS = Object.fromEntries(PROVIDER_LIST.map((p) => [p.id, p]));

/**
 * Из createApp({ providers }) собирает конфигурации включённых провайдеров
 * (провайдер включён, только если заданы все его обязательные поля).
 * Настройки других провайдеров игнорируются.
 * Адреса authorize/token можно переопределить (для тестов).
 */
export function resolveProviderConfigs(input = {}) {
  const out = {};
  for (const p of PROVIDER_LIST) {
    const raw = input && input[p.id];
    const enabled = raw && typeof raw === 'object' && p.required.every((k) => typeof raw[k] === 'string' && raw[k].trim() !== '');
    out[p.id] = enabled ? { ...p.defaults, ...stripEmpty(raw) } : null;
  }
  return out;
}

function stripEmpty(obj) {
  const out = {};
  for (const [k, val] of Object.entries(obj)) if (val != null && val !== '') out[k] = val;
  return out;
}
