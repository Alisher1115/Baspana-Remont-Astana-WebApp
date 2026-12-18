// Диалог объекта (admin): название, адрес, клиент из списка или «Без клиента»,
// статус «В работе / Завершён» и «Удалить объект» с подтверждением (SPEC §13).
import { h } from '../dom.js';
import { get, post, patch, del } from '../api.js';
import { t } from '../i18n/index.js';
import { TITLE_MAX, ADDRESS_MAX } from '../config.js';
import { createDialog } from './dialog.js';
import { field, textInput, selectInput, segmented, formError, showServerError, confirmInline } from './form.js';

/**
 * openObjectDialog({ object?, returnFocus, onSaved(object, { created }), onDeleted() })
 * Без object — создание нового.
 */
export function openObjectDialog({ object = null, returnFocus, onSaved, onDeleted }) {
  const isNew = !object;
  let finished = false;
  const dlg = createDialog({
    title: isNew ? t('objectForm.titleNew') : t('objectForm.titleEdit'),
    form: true,
    onSubmit: () => save(),
  });

  const titleInput = textInput({ maxLength: TITLE_MAX, required: true, autocomplete: 'off', value: object ? object.title : '' });
  const titleField = field({ label: t('objectForm.title'), control: titleInput });
  titleInput.addEventListener('input', () => titleField.clearError());

  const addressInput = textInput({
    maxLength: ADDRESS_MAX,
    autocomplete: 'off',
    value: object ? object.address : '',
  });
  const addressField = field({ label: t('objectForm.address'), control: addressInput });

  // Клиенты подгружаются при открытии; пока — «Без клиента» и текущий клиент объекта.
  const currentClient = object && object.client ? object.client : null;
  const clientSelect = selectInput({}, [
    { value: '', label: t('objectForm.noClient') },
    ...(currentClient ? [{ value: String(currentClient.id), label: currentClient.name }] : []),
  ]);
  clientSelect.value = currentClient ? String(currentClient.id) : '';
  const clientField = field({ label: t('objectForm.client'), control: clientSelect });

  get('/api/clients')
    .then((data) => {
      const clients = (data && data.clients) || [];
      const selected = clientSelect.value;
      const options = [{ value: '', label: t('objectForm.noClient') }];
      for (const c of clients) options.push({ value: String(c.id), label: c.name });
      clientSelect.replaceChildren(...options.map((o) => h('option', { value: o.value, text: o.label })));
      clientSelect.value = options.some((o) => o.value === selected) ? selected : '';
    })
    .catch((err) => {
      if (err && err.status === 401) return;
      clientField.setError(t('objectForm.clientsLoadError'));
    });

  const statusSwitch = isNew
    ? null
    : segmented({
        legend: t('objectForm.status'),
        legendVisible: true,
        value: object.status,
        options: [
          { value: 'active', label: t('objectForm.statusActive') },
          { value: 'done', label: t('objectForm.statusDone') },
        ],
      });

  const deleteSlot = isNew
    ? null
    : h(
        'div',
        { class: 'dialog__danger' },
        confirmInline({
          label: t('objectForm.delete'),
          question: t('objectForm.deleteQuestion'),
          confirmLabel: t('common.delete'),
          cancelLabel: t('common.keep'),
          onConfirm: async () => {
            setBusy(true);
            try {
              await del(`/api/objects/${encodeURIComponent(object.id)}`);
              finished = true;
              dlg.close();
              if (onDeleted) onDeleted();
            } finally {
              if (!finished) setBusy(false);
            }
          },
        }),
      );

  const general = formError();
  const saveBtn = h('button', { class: 'btn btn--primary', type: 'submit', text: t('common.save') });
  const cancelBtn = h('button', { class: 'btn btn--secondary', type: 'button', text: t('common.cancel') });
  cancelBtn.addEventListener('click', () => {
    if (!dlg.busy) dlg.close();
  });

  const fieldset = h(
    'fieldset',
    { class: 'dialog__fieldset' },
    titleField.root,
    addressField.root,
    clientField.root,
    statusSwitch ? statusSwitch.root : null,
    deleteSlot,
  );
  dlg.body.append(fieldset);
  dlg.foot.append(general.el, h('div', { class: 'dialog__actions' }, saveBtn, cancelBtn));

  const fields = {
    title: titleField,
    address: addressField,
    clientId: clientField,
    client: clientField,
    status: statusSwitch ? { setError: (m) => general.set(m), input: statusSwitch.inputs[0] } : null,
  };

  function setBusy(flag) {
    dlg.setBusy(flag);
    fieldset.disabled = flag;
    saveBtn.disabled = flag;
    cancelBtn.disabled = flag;
    saveBtn.textContent = flag ? t('common.saving') : t('common.save');
  }

  async function save() {
    titleField.clearError();
    addressField.clearError();
    general.clear();
    const title = titleInput.value.trim();
    if (!title) {
      titleField.setError(t('errors.title_required'));
      titleInput.focus();
      return;
    }
    const body = {
      title,
      address: addressInput.value.trim(),
      clientId: clientSelect.value ? Number(clientSelect.value) : null,
    };
    if (statusSwitch) body.status = statusSwitch.value;

    setBusy(true);
    try {
      const res = isNew
        ? await post('/api/objects', body)
        : await patch(`/api/objects/${encodeURIComponent(object.id)}`, body);
      finished = true;
      dlg.close();
      if (onSaved) onSaved(res.object, { created: isNew });
    } catch (err) {
      setBusy(false); // сначала разблокировать поля — иначе фокус на поле с ошибкой не встанет
      showServerError(err, fields, general);
    } finally {
      if (!finished && dlg.busy) setBusy(false);
      // кнопка была заблокирована и потеряла фокус — вернуть его в окно
      if (!finished && dlg.isOpen && !dlg.el.contains(document.activeElement)) saveBtn.focus();
    }
  }

  dlg.open({ focus: titleInput, returnFocus });
  return dlg;
}
