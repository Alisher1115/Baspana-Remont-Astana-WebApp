// Локальный вход для разработки (§5.6). Никогда в продакшене.
import { hostName } from '../http.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// Запрос, прошедший через прокси (nginx и т. п.), — уже не локальная разработка.
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded'];

/** Адрес сокета — петлевой: 127.0.0.0/8, ::1 или ::ffff:127.x.x.x. */
export function isLoopbackAddress(address) {
  const a = String(address || '').trim().toLowerCase();
  if (a === '::1' || a === '0:0:0:0:0:0:0:1') return true;
  const v4 = a.startsWith('::ffff:') ? a.slice(7) : a;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/** PUBLIC_URL — http://localhost, http://127.0.0.1 или http://[::1] (любой порт). */
export function isLocalPublicUrl(publicUrl) {
  try {
    const u = new URL(String(publicUrl));
    return u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Dev-вход разрешён: включён флагом, NODE_ENV ≠ production, заголовок Host — localhost/127.0.0.1/[::1]
 * и, сверх §5.6, запрос действительно пришёл с этого компьютера: сокет петлевой и нет заголовков прокси.
 * Заголовок Host задаёт клиент, поэтому одного его недостаточно.
 */
export function devLoginAllowed(enabled, req) {
  if (!enabled || process.env.NODE_ENV === 'production') return false;
  if (!LOCAL_HOSTS.has(hostName(req))) return false;
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return false;
  return !PROXY_HEADERS.some((name) => req.headers[name] !== undefined);
}

export function devLoginBanner() {
  const line = '!'.repeat(72);
  return [
    line,
    '!!  ВНИМАНИЕ: включён DEV_LOGIN=1 — вход без Google.',
    '!!  Кто откроет кабинет в браузере на этом компьютере (http://localhost),',
    '!!  войдёт под любым пользователем. Запросы с других компьютеров',
    '!!  и через прокси dev-вход не получают.',
    '!!  Только для разработки. На сервере уберите DEV_LOGIN из .env.',
    line,
  ].join('\n');
}
