// Общее для OAuth-провайдеров: запросы к серверу провайдера и разбор id_token (§5.2).

export const FETCH_TIMEOUT_MS = 10_000;
export const CLOCK_SKEW_SEC = 60;

/** Ошибка входа через провайдера. Сообщение идёт в лог — без токенов и кодов. */
export class ProviderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Безопасный для лога код ошибки из ответа провайдера (например, invalid_grant). */
function errorCode(json) {
  const code = json && (json.error_type || json.error);
  const s = typeof code === 'string' ? code : code && typeof code === 'object' ? code.type : null;
  return typeof s === 'string' && /^[\w.-]{1,64}$/.test(s) ? s : null;
}

async function request(url, init, what) {
  let res;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'таймаут 10 с' : `${err?.name || 'Error'}: ${err?.cause?.code || err?.message}`;
    throw new ProviderError(`${what}: нет ответа (${reason})`);
  }
  const text = await res.text().catch(() => '');
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const code = errorCode(json);
    throw new ProviderError(`${what}: HTTP ${res.status}${code ? ` (${code})` : ''}`);
  }
  if (!json || typeof json !== 'object') throw new ProviderError(`${what}: ответ не JSON`);
  return { json, text };
}

/** POST application/x-www-form-urlencoded → { json, text }. */
export function postForm(url, fields, what = 'token endpoint') {
  const body = new URLSearchParams();
  for (const [k, val] of Object.entries(fields)) if (val != null) body.set(k, String(val));
  return request(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    },
    what,
  );
}

/** Собирает адрес страницы провайдера; пробелы кодируются как %20. */
export function buildUrl(base, params) {
  const url = new URL(base);
  for (const [k, val] of Object.entries(params)) if (val != null) url.searchParams.set(k, String(val));
  url.search = url.searchParams.toString().replace(/\+/g, '%20');
  return url.toString();
}

/**
 * Разбирает id_token без проверки подписи (токен получен напрямую с token endpoint
 * по TLS — OpenID Connect Core 3.1.3.7 п. 6) и проверяет iss, aud, exp, nonce, sub.
 */
export function verifyIdToken(idToken, { issuers, clientId, nonce }) {
  if (typeof idToken !== 'string' || !idToken) throw new ProviderError('нет id_token в ответе');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new ProviderError('id_token: неверный формат');
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new ProviderError('id_token: не удалось разобрать');
  }
  if (!claims || typeof claims !== 'object') throw new ProviderError('id_token: не удалось разобрать');
  if (!issuers.includes(claims.iss)) throw new ProviderError('id_token: неверный iss');
  const aud = claims.aud;
  const audOk = Array.isArray(aud) ? aud.includes(clientId) && (aud.length === 1 || claims.azp === clientId) : aud === clientId;
  if (!audOk) throw new ProviderError('id_token: неверный aud');
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || !(claims.exp + CLOCK_SKEW_SEC > now)) throw new ProviderError('id_token: истёк');
  if (!nonce || claims.nonce !== nonce) throw new ProviderError('id_token: неверный nonce');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new ProviderError('id_token: нет sub');
  return claims;
}

export function cleanEmail(value) {
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : null;
}
