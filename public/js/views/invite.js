// /invite/:token (SPEC §13 «Вход по ссылке»): та же раскладка, что у входа.
// Ссылка клиента: «Войти в кабинет» (вход на этом устройстве без Google, POST — только по нажатию)
// и «Войти через Google» (привязать Google, чтобы входить с любого устройства). Ссылка владельца — только Google.
// На этом устройстве уже есть вход: ссылка не работает (обычно — та же ссылка из WhatsApp ещё раз) → сразу в кабинет;
// ссылка действует → строка «Вы уже вошли как …» и «Открыть кабинет» (ссылка при этом не тратится).
import { h, mount } from '../dom.js';
import { get, post, isAbort, errorText } from '../api.js';
import { t } from '../i18n/index.js';
import { PROVIDERS } from '../config.js';
import { getUser, setUser, applyUserLanguage } from '../session.js';
import { navigate } from '../router.js';
import { authLayout, providerButtons } from '../ui/auth-layout.js';
import { privacyConsent } from '../ui/privacy-link.js';
import { loading, loadError } from '../ui/states.js';
import { setTitle, redrawOnLangChange } from './common.js';

/** Ссылка не работает, но на этом устройстве уже есть вход — вместо «Попросите новую» сразу открыть кабинет. */
export function openCabinetInstead(valid, user) {
  return !valid && Boolean(user);
}

export function inviteView(ctx) {
  const token = ctx.params.token || '';
  const state = {
    status: 'loading',
    valid: false,
    name: '',
    linkLogin: false,
    senderEmail: '',
    providers: [],
    error: null,
    busy: false,
    loginError: null,
  };

  async function load() {
    state.status = 'loading';
    draw();
    try {
      const [invite, providers] = await Promise.all([
        get(`/api/invites/${encodeURIComponent(token)}`, { signal: ctx.signal, redirectOn401: false }).catch((err) => {
          if (err && err.status === 404) return { valid: false };
          throw err;
        }),
        get('/api/auth/providers', { signal: ctx.signal, redirectOn401: false }),
      ]);
      state.valid = Boolean(invite && invite.valid);
      state.name = invite && typeof invite.name === 'string' ? invite.name : '';
      state.linkLogin = Boolean(invite && invite.linkLogin === true);
      // адрес, с которого придут письма (только если сервер отправляет их через SMTP)
      state.senderEmail = invite && typeof invite.senderEmail === 'string' ? invite.senderEmail : '';
      state.providers = (providers && Array.isArray(providers.providers) ? providers.providers : []).filter((p) =>
        Object.prototype.hasOwnProperty.call(PROVIDERS, p.id),
      );
      state.status = 'ready';
    } catch (err) {
      if (isAbort(err)) return;
      state.status = 'error';
      state.error = err;
    }
    if (!ctx.isActive()) return;
    if (state.status === 'ready' && openCabinetInstead(state.valid, getUser())) {
      openCabinet();
      return;
    }
    draw();
  }

  // Запись /invite/<token> в истории заменяется — токен не остаётся ни в адресной строке, ни в истории.
  function openCabinet() {
    navigate('/', { replace: true });
  }

  // Вход по ссылке (SPEC §5.3): сервер гасит ссылку и ставит cookie sid, затем — в кабинет (openCabinet).
  async function loginByLink(button) {
    state.busy = true;
    state.loginError = null;
    button.disabled = true;
    try {
      const data = await post(`/api/invites/${encodeURIComponent(token)}/login`, undefined, { redirectOn401: false });
      setUser(data.user);
      await applyUserLanguage();
      openCabinet();
    } catch (err) {
      state.busy = false;
      if (err && err.status === 404) state.valid = false; // ссылкой уже вошли или она устарела
      else state.loginError = err;
      if (!ctx.isActive()) return;
      if (openCabinetInstead(state.valid, getUser())) openCabinet();
      else draw();
    }
  }

  function linkContent() {
    const enter = h('button', {
      class: 'btn btn--primary',
      type: 'button',
      disabled: state.busy || null,
      dataset: { focusKey: 'link-login' },
      text: t('invite.loginLink'),
    });
    enter.addEventListener('click', () => loginByLink(enter));
    const google = state.providers.length > 0;
    const buttons = google ? providerButtons(state.providers, { next: '/', invite: token }) : h('div', { class: 'providers' });
    buttons.prepend(enter);
    return [
      state.loginError ? h('p', { class: 'notice notice--error', role: 'alert', text: errorText(state.loginError) }) : null,
      buttons,
      google ? h('p', { class: 'auth__hint', text: t('invite.linkHint') }) : null,
      privacyConsent(),
    ];
  }

  function googleContent() {
    return [
      state.providers.length > 0
        ? providerButtons(state.providers, { next: '/', invite: token })
        : h('p', { class: 'notice', text: t('login.notConfigured') }),
      state.providers.length > 0 ? privacyConsent() : null,
    ];
  }

  // Уже вошли на этом устройстве (клиент снова открыл ссылку или владелец проверяет ссылку клиента):
  // кто вошёл и «Открыть кабинет» — до кнопок входа по ссылке.
  function signedInNotice() {
    const user = getUser();
    if (!user) return [];
    const open = h('button', { class: 'btn btn--secondary auth__action', type: 'button', text: t('invite.openCabinet') });
    open.addEventListener('click', openCabinet);
    const text = state.linkLogin ? t('invite.signedInLink', { name: user.name }) : t('invite.signedIn', { name: user.name });
    return [h('p', { class: 'notice', text }), open];
  }

  function draw() {
    setTitle(t('invite.pageTitle'));
    let content;
    if (state.status === 'loading') {
      content = [h('h1', { class: 'auth__title', text: t('invite.pageTitle') }), loading()];
    } else if (state.status === 'error') {
      content = [h('h1', { class: 'auth__title', text: t('invite.pageTitle') }), loadError(state.error, load)];
    } else if (!state.valid) {
      content = [
        h('h1', { class: 'auth__title', text: t('invite.invalidTitle') }),
        h('p', { class: 'notice notice--error', text: t('login.error.invite_invalid') }),
        h('a', { class: 'btn btn--secondary auth__action', href: '/login', text: t('invite.toLogin') }),
      ];
    } else {
      content = [
        h('h1', { class: 'auth__title', text: t('invite.hello', { name: state.name }) }),
        state.linkLogin ? null : h('p', { class: 'auth__lead', text: t('invite.lead') }),
        state.senderEmail
          ? h('p', { class: 'auth__hint', text: t('invite.senderHint', { email: state.senderEmail }) })
          : null,
        ...signedInNotice(),
        ...(state.linkLogin ? linkContent() : googleContent()),
      ];
    }
    mount(ctx.root, authLayout(...content));
  }

  redrawOnLangChange(ctx, draw);
  load();
}
