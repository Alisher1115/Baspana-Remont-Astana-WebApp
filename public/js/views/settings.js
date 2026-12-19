// /settings (SPEC §13 «Настройки»): язык; для клиента — письма о новых записях (и с какого адреса они приходят);
// «Аккаунт» с «Выйти» (клиенту без Google — с подтверждением); внизу — ссылка на политику конфиденциальности.
// В демо (только владелец, без входа и писем) — один язык: «Аккаунта», «Выйти» и ссылки на политику нет.
import { h, mount, uid, preserveFocus } from '../dom.js';
import { patch, post, errorText } from '../api.js';
import { DEMO } from '../config.js';
import { t } from '../i18n/index.js';
import { getUser, setUser } from '../session.js';
import { navigate } from '../router.js';
import { requestLogout } from '../ui/header.js';
import { langSwitch } from '../ui/lang-switch.js';
import { checkbox } from '../ui/form.js';
import { privacyLink } from '../ui/privacy-link.js';
import { toast } from '../ui/toast.js';
import { setTitle, redrawOnLangChange } from './common.js';

/**
 * Клиенту: с какого адреса приходят письма и что делать, если письмо попало в «Спам»; иначе ''.
 * senderEmail сервер отдаёт, только когда письма уходят через SMTP (в демо его нет). Строка — пока письма
 * клиенту действительно идут: уведомления включены и есть адрес получателя.
 */
export function senderHintText(user) {
  if (!user || user.role !== 'client' || !user.senderEmail || !user.notify) return '';
  const to = user.notifyEmail !== undefined ? user.notifyEmail : user.email;
  return to ? t('settings.notifyFrom', { email: user.senderEmail }) : '';
}

export function settingsView(ctx) {
  let notifyBusy = false;

  function section(titleKey, ...children) {
    const id = uid('settings');
    return h(
      'section',
      { class: 'settings__section', 'aria-labelledby': id },
      h('h2', { class: 'settings__title', id, text: t(titleKey) }),
      ...children,
    );
  }

  async function changeNotify(input, value) {
    // Без disabled: иначе фокус слетит с переключателя. Повторный клик во время сохранения откатываем.
    if (notifyBusy) {
      input.checked = !value;
      return;
    }
    notifyBusy = true;
    try {
      const data = await patch('/api/auth/me', { notify: value });
      if (data && data.user) setUser(data.user);
      toast(t('settings.saved'));
    } catch (err) {
      input.checked = !value;
      toast(errorText(err), { variant: 'error' });
    } finally {
      notifyBusy = false;
      if (ctx.isActive()) preserveFocus(draw);
    }
  }

  // notifyEmail — куда письма уходят на самом деле: почта клиента или, если её нет, почта последнего входа.
  function notifyStatus(user) {
    const to = user.notifyEmail !== undefined ? user.notifyEmail : user.email;
    if (!to) return t('settings.notifyNoEmail');
    return user.notify ? t('settings.notifyTo', { email: to }) : t('settings.notifyOff');
  }

  async function logout(button) {
    button.disabled = true;
    try {
      await post('/api/auth/logout', undefined, { redirectOn401: false });
    } catch (err) {
      if (!err || err.status !== 401) {
        button.disabled = false;
        toast(`${t('header.logoutFailed')} ${errorText(err)}`, { variant: 'error' });
        return;
      }
    }
    setUser(null);
    navigate('/login', { replace: true });
  }

  function draw() {
    const user = getUser();
    if (!user) return;
    setTitle(t('settings.title'));
    const client = user.role === 'client';
    let langHint = t('settings.langHintAdmin');
    if (client) langHint = t('settings.langHintClient');
    else if (DEMO) langHint = t('settings.langHintDemo');

    const langSection = section(
      'settings.lang',
      langSwitch({
        place: 'settings',
        className: 'lang-switch--large',
        onChanged: (ok) => {
          if (ok) toast(t('settings.saved'));
        },
      }),
      h('p', { class: 'field__hint', text: langHint }),
    );

    let notifySection = null;
    if (client) {
      const box = checkbox({
        label: t('settings.notifyLabel'),
        checked: Boolean(user.notify),
        asSwitch: true,
        onChange: (value) => changeNotify(box.input, value),
      });
      box.input.dataset.focusKey = 'settings-notify';
      const fromHint = senderHintText(user);
      notifySection = section(
        'settings.notify',
        box.root,
        h('p', { class: 'settings__status', text: notifyStatus(user) }),
        // settings__status — длинный адрес переносится (overflow-wrap: anywhere), field__hint — мелкий шрифт
        fromHint ? h('p', { class: 'settings__status field__hint', text: fromHint }) : null,
      );
    }

    let accountSection = null;
    if (!DEMO) {
      const logoutBtn = h('button', { class: 'btn btn--secondary', type: 'button', text: t('header.logout') });
      // клиенту без Google — сначала подтверждение, как в шапке (SPEC §13)
      logoutBtn.addEventListener('click', () => requestLogout(getUser(), logoutBtn, () => logout(logoutBtn)));
      accountSection = section(
        'settings.account',
        h(
          'p',
          { class: 'settings__account' },
          h('span', { class: 'settings__name', text: user.name }),
          user.email ? h('span', { class: 'settings__email', text: user.email }) : null,
        ),
        logoutBtn,
      );
    }

    mount(
      ctx.root,
      h(
        'div',
        { class: 'page page--narrow settings' },
        h('div', { class: 'page-head' }, h('h1', { class: 'page-title', text: t('settings.title') })),
        langSection,
        notifySection,
        accountSection,
        privacyLink('settings__privacy'),
      ),
    );
  }

  redrawOnLangChange(ctx, draw);
  draw();
}
