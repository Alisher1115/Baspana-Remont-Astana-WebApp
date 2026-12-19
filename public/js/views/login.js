// /login (SPEC §13 «Вход»): кнопки включённых провайдеров, строка о политике конфиденциальности,
// подсказка для клиентов без Google (ссылка для входа в WhatsApp), ошибки ?error=, dev-вход.
import { h, mount } from '../dom.js';
import { get, post, isAbort, errorText } from '../api.js';
import { t } from '../i18n/index.js';
import { safeNextPath } from '../format.js';
import { PROVIDERS } from '../config.js';
import { setUser, applyUserLanguage } from '../session.js';
import { navigate } from '../router.js';
import { authLayout, providerButtons } from '../ui/auth-layout.js';
import { privacyConsent } from '../ui/privacy-link.js';
import { loading, loadError } from '../ui/states.js';
import { setTitle, redrawOnLangChange } from './common.js';

const LOGIN_ERRORS = ['no_access', 'cancelled', 'expired', 'failed', 'invite_invalid', 'too_many'];

function loginErrorText(code, provider) {
  if (!LOGIN_ERRORS.includes(code)) return null;
  if (code === 'failed') {
    return Object.prototype.hasOwnProperty.call(PROVIDERS, provider)
      ? t('login.error.failed', { provider: PROVIDERS[provider].name })
      : t('login.error.failedGeneric');
  }
  return t(`login.error.${code}`);
}

export function loginView(ctx) {
  const next = safeNextPath(ctx.query.get('next')) || '/';
  const errorCode = ctx.query.get('error');
  const providerParam = ctx.query.get('provider');
  const state = { status: 'loading', providers: [], devLogin: false, devUsers: [], error: null, devError: null, devBusy: false };

  async function load() {
    state.status = 'loading';
    draw();
    try {
      const data = await get('/api/auth/providers', { signal: ctx.signal, redirectOn401: false });
      state.providers = (data && Array.isArray(data.providers) ? data.providers : []).filter((p) =>
        Object.prototype.hasOwnProperty.call(PROVIDERS, p.id),
      );
      state.devLogin = Boolean(data && data.devLogin);
      state.devUsers = [];
      if (state.devLogin) {
        try {
          const dev = await get('/api/auth/dev-users', { signal: ctx.signal, redirectOn401: false });
          state.devUsers = (dev && dev.users) || [];
        } catch (err) {
          if (isAbort(err)) return;
          state.devError = err;
        }
      }
      state.status = 'ready';
    } catch (err) {
      if (isAbort(err)) return;
      state.status = 'error';
      state.error = err;
    }
    if (ctx.isActive()) draw();
  }

  async function devLogin(user, button) {
    state.devBusy = true;
    state.devError = null;
    button.disabled = true;
    try {
      const data = await post('/api/auth/dev-login', { userId: user.id }, { redirectOn401: false });
      setUser(data.user);
      await applyUserLanguage();
      navigate(next, { replace: true });
    } catch (err) {
      state.devBusy = false;
      state.devError = err;
      if (ctx.isActive()) draw();
    }
  }

  function devBlock() {
    const buttons = state.devUsers.map((user) => {
      const button = h('button', {
        class: 'btn btn--secondary dev__btn',
        type: 'button',
        disabled: state.devBusy || null,
        dataset: { focusKey: `dev-${user.id}` },
        text: t('login.dev.as', { name: user.name, role: t(user.role === 'admin' ? 'role.admin' : 'role.client') }),
      });
      button.addEventListener('click', () => devLogin(user, button));
      return button;
    });
    return h(
      'section',
      { class: 'dev', 'aria-labelledby': 'dev-title' },
      h('h2', { class: 'dev__title', id: 'dev-title', text: t('login.dev.title') }),
      buttons.length ? h('div', { class: 'dev__list' }, buttons) : null,
      state.devError ? h('p', { class: 'form-error', role: 'alert', text: errorText(state.devError) }) : null,
    );
  }

  function draw() {
    setTitle(t('login.title'));
    const content = [
      h('h1', { class: 'auth__title', text: t('login.title') }),
      h('p', { class: 'auth__lead', text: t('login.lead') }),
    ];
    const message = loginErrorText(errorCode, providerParam);
    if (message) content.push(h('p', { class: 'notice notice--error', role: 'alert', text: message }));

    if (state.status === 'loading') content.push(loading());
    else if (state.status === 'error') content.push(loadError(state.error, load));
    else {
      if (state.providers.length > 0) {
        content.push(providerButtons(state.providers, { next }));
        content.push(privacyConsent());
      } else if (!state.devLogin) {
        content.push(h('p', { class: 'notice', text: t('login.notConfigured') }));
      }
      // Клиент входит и по ссылке — даже когда Google не настроен.
      content.push(h('p', { class: 'auth__hint', text: t('login.noAccess') }));
      if (state.devLogin) content.push(devBlock());
    }
    mount(ctx.root, authLayout(...content));
  }

  redrawOnLangChange(ctx, draw);
  load();
}
