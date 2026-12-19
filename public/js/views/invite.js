// /invite/:token (SPEC §13 «Приглашение»): та же раскладка, что у входа.
import { h, mount } from '../dom.js';
import { get, isAbort } from '../api.js';
import { t } from '../i18n/index.js';
import { PROVIDERS } from '../config.js';
import { authLayout, providerButtons } from '../ui/auth-layout.js';
import { privacyConsent } from '../ui/privacy-link.js';
import { loading, loadError } from '../ui/states.js';
import { setTitle, redrawOnLangChange } from './common.js';

export function inviteView(ctx) {
  const token = ctx.params.token || '';
  const state = { status: 'loading', valid: false, name: '', senderEmail: '', providers: [], error: null };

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
    if (ctx.isActive()) draw();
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
        h('p', { class: 'auth__lead', text: t('invite.lead') }),
        state.senderEmail
          ? h('p', { class: 'auth__hint', text: t('invite.senderHint', { email: state.senderEmail }) })
          : null,
        state.providers.length > 0
          ? providerButtons(state.providers, { next: '/', invite: token })
          : h('p', { class: 'notice', text: t('login.notConfigured') }),
        state.providers.length > 0 ? privacyConsent() : null,
      ];
    }
    mount(ctx.root, authLayout(...content));
  }

  redrawOnLangChange(ctx, draw);
  load();
}
