// Диалог клиента (admin, SPEC §13): имя, телефон, почта Google, язык, письма.
// После создания — экран со ссылкой для входа. В правке — «Как входит» (последний вход, входы Google
// с «Отвязать», активные входы и «Выйти на всех устройствах»), «Ссылка для входа», «Удалить клиента».
// В демо входа, приглашений и писем нет: после создания окно закрывается, «Как входит» и ссылки
// для входа не показываются, подсказки говорят, что письма и WhatsApp — в полной версии.
import { h, uid, append } from '../dom.js';
import { post, patch, del, errorText } from '../api.js';
import { t } from '../i18n/index.js';
import { formatTimestamp } from '../format.js';
import { NAME_MAX, PHONE_MAX, EMAIL_MAX, PROVIDERS, DEMO } from '../config.js';
import { createDialog } from './dialog.js';
import { field, textInput, segmented, checkbox, formError, showServerError, confirmInline } from './form.js';
import { invitePanel } from './invite-panel.js';
import { toast } from './toast.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function providerName(id) {
  return PROVIDERS[id] ? PROVIDERS[id].name : String(id);
}

/** «Последний вход: 18.12.2026, по ссылке» / «…, через Google» / «Ещё не входил(а)» (Client.lastLogin). */
export function lastLoginText(client) {
  const last = client && client.lastLogin;
  if (!last || !last.at) return t('clients.neverLoggedIn');
  const key = last.method === 'link' ? 'clients.lastLoginLink' : 'clients.lastLoginGoogle';
  return t(key, { date: formatTimestamp(last.at) });
}

/**
 * openClientDialog({ client?, returnFocus, onChanged })
 * onChanged() — после любого изменения на сервере (список клиентов перечитывается).
 */
export function openClientDialog({ client = null, returnFocus, onChanged }) {
  const isNew = !client;
  let current = client ? { ...client, identities: [...(client.identities || [])] } : null;
  let finished = false;
  let inviteShown = false; // после создания окно показывает ссылку — повторной отправки формы нет
  const changed = () => {
    if (onChanged) onChanged();
  };

  const dlg = createDialog({
    title: isNew ? t('clientForm.titleNew') : t('clientForm.titleEdit'),
    form: true,
    onSubmit: () => save(),
  });

  // ---------- поля ----------
  const nameInput = textInput({ maxLength: NAME_MAX, required: true, autocomplete: 'off', value: current ? current.name : '' });
  const nameField = field({ label: t('clientForm.name'), control: nameInput });
  nameInput.addEventListener('input', () => nameField.clearError());

  const phoneInput = textInput({
    type: 'tel',
    inputMode: 'tel',
    maxLength: PHONE_MAX,
    autocomplete: 'off',
    value: current ? current.phone : '',
  });
  const phoneField = field({
    label: t('clientForm.phone'),
    control: phoneInput,
    hint: t(DEMO ? 'clientForm.phoneHintDemo' : 'clientForm.phoneHint'),
  });

  const emailInput = textInput({
    type: 'email',
    inputMode: 'email',
    maxLength: EMAIL_MAX,
    autocomplete: 'off',
    autocapitalize: 'off',
    value: current && current.email ? current.email : '',
  });
  emailInput.spellcheck = false;
  const emailField = field({
    label: t('clientForm.email'),
    control: emailInput,
    hint: t(DEMO ? 'clientForm.emailHintDemo' : 'clientForm.emailHint'),
  });
  emailInput.addEventListener('input', () => emailField.clearError());

  const langSwitchField = segmented({
    legend: t('clientForm.lang'),
    legendVisible: true,
    value: current ? current.lang : 'ru',
    options: [
      { value: 'ru', label: t('lang.ru') },
      { value: 'kk', label: t('lang.kk') },
    ],
  });
  const langHint = h('p', { class: 'field__hint', text: t(DEMO ? 'clientForm.langHintDemo' : 'clientForm.langHint') });
  const langBlock = h('div', { class: 'field' }, langSwitchField.root, langHint);

  const notifyBox = checkbox({
    label: t(DEMO ? 'clientForm.notifyDemo' : 'clientForm.notify'),
    checked: current ? current.notify : true,
  });

  const fields = {
    name: nameField,
    phone: phoneField,
    email: emailField,
    lang: { setError: (m) => general.set(m), input: langSwitchField.inputs[0] },
    notify: { setError: (m) => general.set(m), input: notifyBox.input },
  };

  const general = formError();
  const saveBtn = h('button', { class: 'btn btn--primary', type: 'submit', text: t('common.save') });
  const cancelBtn = h('button', { class: 'btn btn--secondary', type: 'button', text: t('common.cancel') });
  cancelBtn.addEventListener('click', () => {
    if (!dlg.busy) dlg.close();
  });

  const fieldset = h(
    'fieldset',
    { class: 'dialog__fieldset' },
    nameField.root,
    phoneField.root,
    emailField.root,
    langBlock,
    notifyBox.root,
    isNew || DEMO ? null : loginsSection(),
    isNew || DEMO ? null : inviteSection(),
    isNew ? null : deleteSection(),
  );
  dlg.body.append(fieldset);
  dlg.foot.append(general.el, h('div', { class: 'dialog__actions' }, saveBtn, cancelBtn));

  function setBusy(flag) {
    dlg.setBusy(flag);
    fieldset.disabled = flag;
    saveBtn.disabled = flag;
    cancelBtn.disabled = flag;
    saveBtn.textContent = flag ? t('common.saving') : t('common.save');
  }

  // ---------- «Как входит» ----------
  function loginsSection() {
    const titleId = uid('logins');
    const lastLogin = h('p', { class: 'logins__meta' });
    const list = h('ul', { class: 'logins' });
    const sessions = h('div', { class: 'logins__item' });
    const section = h(
      'section',
      { class: 'dialog__section', 'aria-labelledby': titleId },
      h('h3', { class: 'dialog__section-title', id: titleId, text: t('clientForm.logins') }),
      lastLogin,
      list,
      sessions,
    );
    const render = () => {
      lastLogin.textContent = lastLoginText(current);
      renderSessions();
      if (current.identities.length === 0) {
        list.replaceChildren(h('li', { class: 'logins__empty', text: t('clientForm.noGoogle') }));
        return;
      }
      list.replaceChildren(
        ...current.identities.map((identity) => {
          const provider = providerName(identity.provider);
          const label = identity.label ? `${provider}: ${identity.label}` : provider;
          // Почта в карточке совпадает с почтой этого входа — сервер уберёт её вместе со входом,
          // иначе клиент снова вошёл бы по ней (SPEC §6 «Клиенты»).
          const cardEmail =
            current.email && identity.label && identity.label.toLowerCase() === String(current.email).toLowerCase()
              ? current.email
              : null;
          return h(
            'li',
            { class: 'logins__item' },
            h(
              'p',
              { class: 'logins__text' },
              h('span', { class: 'logins__label', text: label }),
              identity.lastLoginAt
                ? h('span', { class: 'logins__meta', text: t('clientForm.lastLogin', { date: formatTimestamp(identity.lastLoginAt) }) })
                : null,
            ),
            confirmInline({
              label: t('clientForm.unlink'),
              triggerClass: 'btn btn--secondary btn--small',
              triggerProps: { 'aria-label': t('clientForm.unlinkLabel', { login: label }) },
              question: cardEmail
                ? t('clientForm.unlinkQuestionEmail', { provider, email: cardEmail })
                : t('clientForm.unlinkQuestion', { provider }),
              confirmLabel: t('clientForm.unlink'),
              cancelLabel: t('common.cancel'),
              onConfirm: async () => {
                await del(
                  `/api/clients/${encodeURIComponent(current.id)}/identities/${encodeURIComponent(identity.id)}`,
                );
                current.identities = current.identities.filter((i) => i.id !== identity.id);
                current.activeSessions = 0; // сервер закрыл все сессии клиента вместе со входом
                if (cardEmail) {
                  current.email = null;
                  // поле очищаем, только если в нём та же почта (не трогаем то, что Азина уже начала вводить)
                  if (emailInput.value.trim().toLowerCase() === cardEmail.toLowerCase()) emailInput.value = '';
                }
                render();
                toast(t('toast.loginUnlinked'));
                changed();
                const first = list.querySelector('button');
                (first || nameInput).focus();
              },
            }),
          );
        }),
      );
    };
    // «Активных входов: N» и «Выйти на всех устройствах» (SPEC §13): сервер удаляет все сессии клиента.
    function renderSessions() {
      const count = Number(current.activeSessions) || 0;
      // append(), а не replaceChildren(…, null): DOM превратил бы null в текст «null».
      sessions.replaceChildren();
      append(
        sessions,
        h('p', { class: 'logins__text' }, h('span', { class: 'logins__label', text: t('clientForm.sessions', { count }) })),
        count > 0
          ? confirmInline({
              label: t('clientForm.logoutAll'),
              triggerClass: 'btn btn--secondary btn--small',
              question: t('clientForm.logoutAllQuestion'),
              confirmLabel: t('clientForm.logoutAll'),
              cancelLabel: t('common.cancel'),
              onConfirm: async () => {
                await del(`/api/clients/${encodeURIComponent(current.id)}/sessions`);
                current.activeSessions = 0;
                render();
                toast(t('toast.loggedOutAll'));
                changed();
                const first = section.querySelector('button');
                (first || nameInput).focus();
              },
            })
          : null,
      );
    }
    render();
    return section;
  }

  // ---------- «Новая ссылка для входа» ----------
  function inviteSection() {
    const titleId = uid('invite');
    const slot = h('div', { class: 'dialog__invite' });
    const hint = h('p', {
      class: 'field__hint',
      text:
        current.invite && current.invite.expiresAt
          ? t('clientForm.inviteActive', { date: formatTimestamp(current.invite.expiresAt) })
          : t('clientForm.newInviteHint'),
    });
    const error = h('p', { class: 'form-error', role: 'alert' });
    const button = h('button', { class: 'btn btn--secondary', type: 'button', text: t('clientForm.newInvite') });
    button.addEventListener('click', async () => {
      button.disabled = true;
      error.textContent = '';
      try {
        const res = await post(`/api/clients/${encodeURIComponent(current.id)}/invite`);
        const panel = invitePanel(res.invite, {
          name: nameInput.value.trim() || current.name,
          phone: phoneInput.value.trim() || current.phone,
          lang: langSwitchField.value || current.lang,
          notify: notifyBox.input.checked,
        });
        slot.replaceChildren(panel.root);
        hint.hidden = true;
        changed();
        panel.copyBtn.focus();
      } catch (err) {
        button.disabled = false;
        error.textContent = t('clientForm.inviteFailed', { reason: errorText(err) });
      }
    });
    slot.append(hint, error, button);
    return h(
      'section',
      { class: 'dialog__section', 'aria-labelledby': titleId },
      h('h3', { class: 'dialog__section-title', id: titleId, text: t('clientForm.inviteTitle') }),
      slot,
    );
  }

  // ---------- «Удалить клиента» ----------
  function deleteSection() {
    return h(
      'div',
      { class: 'dialog__danger' },
      confirmInline({
        label: t('clientForm.delete'),
        question: t(DEMO ? 'clientForm.deleteQuestionDemo' : 'clientForm.deleteQuestion'),
        confirmLabel: t('common.delete'),
        cancelLabel: t('common.keep'),
        onConfirm: async () => {
          setBusy(true);
          try {
            await del(`/api/clients/${encodeURIComponent(current.id)}`);
            finished = true;
            dlg.close();
            toast(t('toast.clientDeleted'));
            changed();
          } finally {
            if (!finished) setBusy(false);
          }
        },
      }),
    );
  }

  // ---------- после создания: ссылка для входа ----------
  function showInvite(created, invite) {
    inviteShown = true;
    dlg.setTitle(t('clientForm.inviteTitle'));
    const panel = invitePanel(invite, created);
    dlg.body.replaceChildren(
      h('p', { class: 'dialog__lead', text: t('clientForm.created', { name: created.name }) }),
      panel.root,
    );
    const done = h('button', { class: 'btn btn--primary', type: 'button', text: t('common.done') });
    done.addEventListener('click', () => dlg.close());
    dlg.foot.replaceChildren(h('div', { class: 'dialog__actions' }, done));
    panel.copyBtn.focus();
  }

  async function save() {
    if (inviteShown) {
      dlg.close();
      return;
    }
    for (const f of [nameField, phoneField, emailField]) f.clearError();
    general.clear();
    const name = nameInput.value.trim();
    const email = emailInput.value.trim().toLowerCase();
    let first = null;
    if (!name) {
      nameField.setError(t('errors.name_required'));
      first = first || nameInput;
    }
    if (email && (!EMAIL_RE.test(email) || email.length > EMAIL_MAX)) {
      emailField.setError(t('errors.email_invalid'));
      first = first || emailInput;
    }
    if (first) {
      first.focus();
      return;
    }
    const body = {
      name,
      phone: phoneInput.value.trim(),
      email: email || null,
      lang: langSwitchField.value || 'ru',
      notify: notifyBox.input.checked,
    };

    setBusy(true);
    try {
      if (isNew) {
        const res = await post('/api/clients', body);
        current = res.client;
        // Без ссылки для входа (в демо её нет) показывать нечего — клиент сохранён, окно закрываем.
        if (DEMO || !res.invite) {
          finished = true;
          changed(); // до close(): список перечитывается в обработчике закрытия окна
          dlg.close();
          toast(t('toast.clientAdded'));
          return;
        }
        setBusy(false);
        toast(t('toast.clientAdded'));
        changed();
        showInvite(res.client, res.invite);
        return;
      }
      await patch(`/api/clients/${encodeURIComponent(current.id)}`, body);
      finished = true;
      dlg.close();
      toast(t('toast.clientSaved'));
      changed();
    } catch (err) {
      setBusy(false);
      showServerError(err, fields, general);
    } finally {
      if (!finished && dlg.busy) setBusy(false);
      // кнопка была заблокирована и потеряла фокус — вернуть его в окно
      if (!finished && dlg.isOpen && !dlg.el.contains(document.activeElement)) saveBtn.focus();
    }
  }

  dlg.open({ focus: nameInput, returnFocus });
  return dlg;
}
