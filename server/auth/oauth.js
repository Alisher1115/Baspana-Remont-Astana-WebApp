// Вход через провайдера (только Google): /auth/:provider/start и /auth/:provider/callback (§5.1).
import { nowIso, isoIn, systemClock, tx } from '../db.js';
import { parseCookies, redirect, serializeCookie } from '../http.js';
import { PROVIDERS } from './providers/index.js';
import { findActiveInviteByHash, markInviteUsed } from './invites.js';
import { findUserByEmail, getUserById } from './users.js';
import { createSession, deleteRequestSession } from './sessions.js';
import { randomToken, safeEqual, sha256b64url, sha256hex } from './tokens.js';

export const FLOW_COOKIE = 'oflow';
export const FLOW_TTL_MS = 10 * 60 * 1000;

/**
 * Безопасный путь возврата после входа: начинается с «/», не с «//» и не с «/\»,
 * без управляющих символов. Иначе «/». Не-ASCII символы кодируются для заголовка Location.
 */
export function safeNext(value) {
  if (typeof value !== 'string' || !value || value.length > 1000) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return '/';
  try {
    return value.replace(/[^\x21-\x7e]+/g, (s) => encodeURIComponent(s));
  } catch {
    return '/';
  }
}

export function createOAuth({ db, publicUrl, secure, configs, logger, clock = systemClock }) {
  const flowCookie = (value, maxAge) =>
    serializeCookie(FLOW_COOKIE, value, {
      httpOnly: true,
      path: '/auth',
      maxAge,
      // Google возвращает пользователя обычным переходом (GET-редирект верхнего уровня):
      // cookie с SameSite=Lax в таком переходе отправляется, None не нужен.
      sameSite: 'Lax',
      secure,
    });
  const clearFlow = () => flowCookie('', 0);
  const redirectUri = (id) => `${publicUrl}/auth/${id}/callback`;
  const fail = (req, res, code, providerId) => {
    const q = new URLSearchParams({ error: code });
    if (providerId) q.set('provider', providerId);
    redirect(req, res, `/login?${q}`, [clearFlow()]);
  };

  // Только собственные ключи: для «/auth/constructor/start» PROVIDERS["constructor"] иначе нашёл бы Object.
  const providerOf = (id) => (Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : null);
  const configOf = (id) => (providerOf(id) && Object.hasOwn(configs, id) ? configs[id] : null);

  function enabledProviders() {
    return Object.values(PROVIDERS)
      .filter((p) => configs[p.id])
      .map((p) => ({ id: p.id, name: p.name }));
  }

  /** GET /auth/:provider/start?next=&invite= */
  function start(req, res, providerId, query) {
    const provider = providerOf(providerId);
    const cfg = configOf(providerId);
    if (!cfg) {
      redirect(req, res, '/login?error=failed');
      return;
    }
    const state = randomToken(32);
    const nonce = randomToken(32);
    const verifier = randomToken(32); // PKCE S256
    const invite = query.get('invite');
    const inviteHash = invite && invite.length <= 200 ? sha256hex(invite) : null;
    db.prepare(
      `INSERT INTO oauth_flows (state_hash, provider, code_verifier, nonce, next_path, invite_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(sha256hex(state), providerId, verifier, nonce, safeNext(query.get('next')), inviteHash, isoIn(FLOW_TTL_MS, clock), nowIso(clock));
    const location = provider.authorizeUrl(cfg, {
      redirectUri: redirectUri(providerId),
      state,
      nonce,
      codeChallenge: sha256b64url(verifier),
    });
    redirect(req, res, location, [flowCookie(state, FLOW_TTL_MS / 1000)]);
  }

  /** Берёт flow по state (одноразово). null — нет, чужой провайдер или просрочен. */
  function takeFlow(req, providerId, state) {
    const cookieState = parseCookies(req.headers.cookie)[FLOW_COOKIE];
    if (!safeEqual(state, cookieState)) return null;
    const hash = sha256hex(state);
    const flow = db.prepare('SELECT * FROM oauth_flows WHERE state_hash = ? AND provider = ?').get(hash, providerId);
    if (!flow) return null;
    db.prepare('DELETE FROM oauth_flows WHERE state_hash = ?').run(hash);
    return flow.expires_at > nowIso(clock) ? flow : null;
  }

  /**
   * Определяет пользователя по личности от провайдера (§5.1 п. 5) и создаёт сессию —
   * всё в одной транзакции. → { cookie } или { error }.
   */
  function login(req, identity, flow) {
    return tx(db, () => {
      const now = nowIso(clock);
      const existing = db
        .prepare('SELECT * FROM identities WHERE provider = ? AND subject = ?')
        .get(identity.provider, identity.subject);
      let userId = null;
      if (existing) {
        userId = Number(existing.user_id);
        db.prepare('UPDATE identities SET email = ?, last_login_at = ? WHERE id = ?')
          .run(identity.email, now, existing.id);
        // Вошли через Google со страницы своей же ссылки для входа: ссылка своё отработала и гасится —
        // иначе до 7 дней ею можно было бы войти в кабинет кнопкой «Войти в кабинет» (§5.3).
        // Ссылку другого пользователя не трогаем: чужой аккаунт Google не может её «сжечь».
        if (flow.invite_hash) {
          const invite = findActiveInviteByHash(db, flow.invite_hash, clock);
          if (invite && Number(invite.user_id) === userId) markInviteUsed(db, invite.token_hash, clock);
        }
      } else {
        if (flow.invite_hash) {
          const invite = findActiveInviteByHash(db, flow.invite_hash, clock);
          if (!invite || !markInviteUsed(db, invite.token_hash, clock)) return { error: 'invite_invalid' };
          userId = Number(invite.user_id);
        } else if (identity.emailVerified && identity.email) {
          const user = findUserByEmail(db, identity.email);
          if (user) {
            userId = Number(user.id);
            // Клиент вошёл по почте — уже отправленная ссылка-приглашение больше не нужна.
            // Иначе до 7 дней она оставалась бы ключом, которым можно привязать ещё один аккаунт Google.
            db.prepare('DELETE FROM invites WHERE user_id = ? AND used_at IS NULL').run(userId);
          }
        }
        if (!userId) return { error: 'no_access' };
        db.prepare(
          `INSERT INTO identities (user_id, provider, subject, email, created_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(userId, identity.provider, identity.subject, identity.email, now, now);
      }
      // Имя от провайдера — только подсказка: не перезаписываем имя, заданное владельцем.
      if (identity.name) {
        const user = getUserById(db, userId);
        if (user && !String(user.name).trim()) {
          db.prepare('UPDATE users SET name = ?, updated_at = ? WHERE id = ?').run(identity.name, now, userId);
        }
      }
      deleteRequestSession(db, req);
      return { cookie: createSession(db, userId, secure, clock, { method: 'google' }) };
    });
  }

  /** Callback провайдера (GET-редирект от Google). params — query запроса. */
  async function callback(req, res, providerId, params) {
    const provider = providerOf(providerId);
    const cfg = configOf(providerId);
    const state = params.get('state') || '';

    if (params.get('error')) {
      if (cfg && state) takeFlow(req, providerId, state);
      fail(req, res, 'cancelled');
      return;
    }
    if (!cfg) {
      fail(req, res, 'failed', provider ? providerId : null);
      return;
    }
    const flow = takeFlow(req, providerId, state);
    if (!flow) {
      fail(req, res, 'expired');
      return;
    }
    const code = params.get('code');
    if (!code || code.length > 4096) {
      logger.warn(`[вход] ${providerId}: в ответе провайдера нет code`);
      fail(req, res, 'failed', providerId);
      return;
    }

    let identity;
    try {
      identity = await provider.exchange(cfg, { code, redirectUri: redirectUri(providerId), flow });
    } catch (err) {
      const reason = err?.name === 'ProviderError' ? err.message : `${err?.name || 'Error'}: ${err?.message}`;
      logger.warn(`[вход] ${providerId}: ${reason}`);
      fail(req, res, 'failed', providerId);
      return;
    }

    const result = login(req, identity, flow);
    if (result.error) {
      logger.info?.(`[вход] ${providerId}: ${result.error}`);
      fail(req, res, result.error);
      return;
    }
    redirect(req, res, flow.next_path || '/', [clearFlow(), result.cookie]);
  }

  return { enabledProviders, start, callback };
}
