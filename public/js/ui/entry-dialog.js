// Диалог записи (SPEC §13): доход/расход, сумма, описание, дата, фото чеков к расходу.
// Сохранение: запись (POST/PATCH) → по очереди новые фото → удаление убранных.
// Ошибка одного фото не теряет запись: окно остаётся открытым, «Сохранить» повторяет загрузку.
// Без права загрузки (CAN_UPLOAD_PHOTOS, в демо — не у всех) приложенные фото видны, но добавить
// или убрать их нельзя: кнопки «Добавить фото» и «×» не показываются. Пока право не известно
// (null: в демо ответ о нём ещё не пришёл) — нет ни кнопок, ни подсказки «только редакторы»;
// открытое окно перерисовывает блок фото, когда право станет известно (onCanUploadChange).
import { h, icon, uid } from '../dom.js';
import { post, patch, del, uploadPhoto, errorText } from '../api.js';
import { t } from '../i18n/index.js';
import { parseAmount, todayLocal, isValidDate } from '../format.js';
import { DESCRIPTION_MAX, PHOTO_LIMIT, CAN_UPLOAD_PHOTOS, onCanUploadChange } from '../config.js';
import { compressPhoto } from '../photos.js';
import { createDialog } from './dialog.js';
import { field, textArea, amountInput, segmented, formError, showServerError, confirmInline } from './form.js';
import { toast } from './toast.js';

function copyEntry(entry) {
  return { ...entry, attachments: Array.isArray(entry.attachments) ? [...entry.attachments] : [] };
}

/**
 * openEntryDialog({ objectId, entry?, kind?, returnFocus, onChange })
 * entry — для правки; kind — для новой записи ('income' | 'expense').
 * onChange({ entry?, totals?, deletedId? }) вызывается после каждого успешного изменения на сервере.
 */
export function openEntryDialog({ objectId, entry = null, kind: initialKind = 'expense', returnFocus, onChange }) {
  let saved = entry ? copyEntry(entry) : null; // последняя версия записи с сервера
  let createdHere = false;
  let finished = false;
  let kind = saved ? saved.kind : initialKind === 'income' ? 'income' : 'expense';
  const removed = new Set(); // id уже загруженных фото, которые пользователь убрал
  let pending = []; // новые фото: { key, blob, url, promise, failed }

  const report = (patchData) => {
    if (onChange) onChange({ ...patchData, entry: patchData.entry ? copyEntry(patchData.entry) : undefined });
  };

  const titleText = () => {
    if (saved) return kind === 'income' ? t('entry.titleEditIncome') : t('entry.titleEditExpense');
    return kind === 'income' ? t('entry.titleNewIncome') : t('entry.titleNewExpense');
  };

  const dlg = createDialog({ title: titleText(), form: true, onSubmit: () => save() });
  dlg.el.classList.add('dialog--entry');

  // ---------- поля ----------
  const kindSwitch = segmented({
    legend: t('entry.kind'),
    className: 'segmented--kind',
    value: kind,
    options: [
      { value: 'income', label: t('entry.kindIncome'), modifier: 'income' },
      { value: 'expense', label: t('entry.kindExpense'), modifier: 'expense' },
    ],
    onChange: (value) => {
      kind = value;
      dlg.setTitle(titleText());
      renderPhotos();
    },
  });

  const amountFieldRef = { current: null };
  const amount = amountInput({
    value: saved ? saved.amount : '',
    onState: (state) => {
      const f = amountFieldRef.current;
      if (!f) return;
      if (state === 'decimal') f.setError(t('errors.amount_decimal'));
      else f.clearError();
    },
  });
  const amountField = field({
    label: t('entry.amount'),
    control: amount.root,
    input: amount.input,
    srSuffix: t('entry.amountSuffix'),
    className: 'field--amount',
  });
  amountFieldRef.current = amountField;

  const descInput = textArea({
    rows: 2,
    maxLength: DESCRIPTION_MAX,
    required: true,
    autocomplete: 'off',
    value: saved ? saved.description : '',
  });
  const descField = field({ label: t('entry.description'), control: descInput });
  descInput.addEventListener('input', () => descField.clearError());

  const dateInput = h('input', {
    class: 'input input--date',
    type: 'date',
    required: true,
    min: '2000-01-01',
    max: '2100-12-31',
    value: saved ? saved.date : todayLocal(),
  });
  const dateField = field({ label: t('entry.date'), control: dateInput, className: 'field--date' });
  dateInput.addEventListener('input', () => dateField.clearError());

  const fields = { amount: amountField, description: descField, date: dateField, kind: null };

  // ---------- фото чеков ----------
  const photosTitleId = uid('photos');
  const thumbs = h('ul', { class: 'thumbs' });
  const photoStatus = h('p', { class: 'photos__status', 'aria-live': 'polite' });
  const readOnlyHint = h('p', { class: 'field__hint', text: t('errors.photo_upload_unavailable'), hidden: true });
  const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, tabIndex: -1 });
  const addBtn = h(
    'button',
    { class: 'btn btn--secondary photos__add', type: 'button' },
    icon('camera'),
    t('entry.addPhoto'),
  );
  addBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    addFiles(files);
  });
  const photosBlock = h(
    'section',
    { class: 'photos', 'aria-labelledby': photosTitleId },
    h('h3', { class: 'photos__title', id: photosTitleId, text: t('entry.photos') }),
    thumbs,
    photoStatus,
    readOnlyHint,
    addBtn,
    fileInput,
  );

  const keptExisting = () => (saved ? saved.attachments.filter((a) => !removed.has(a.id)) : []);

  function addFiles(files) {
    if (files.length === 0 || CAN_UPLOAD_PHOTOS !== true) return;
    photoStatus.textContent = '';
    const room = PHOTO_LIMIT - keptExisting().length - pending.length;
    const accepted = files.slice(0, Math.max(0, room));
    if (accepted.length < files.length) photoStatus.textContent = t('errors.photo_limit');
    for (const file of accepted) {
      const item = { key: uid('photo'), blob: null, url: null, failed: false, promise: null };
      item.promise = compressPhoto(file)
        .then(({ blob }) => {
          if (!pending.includes(item)) return;
          item.blob = blob;
          item.url = URL.createObjectURL(blob);
        })
        .catch(() => {
          pending = pending.filter((p) => p !== item);
          photoStatus.textContent = t('errors.photo_decode');
        })
        .finally(() => {
          item.promise = null;
          renderPhotos();
        });
      pending.push(item);
    }
    renderPhotos();
  }

  function removeButton(label, onRemove) {
    const btn = h('button', { class: 'thumb__remove', type: 'button', 'aria-label': label }, icon('close'));
    btn.addEventListener('click', () => {
      onRemove();
      renderPhotos();
      // фокус — на кнопку «Добавить фото» или на следующую миниатюру, чтобы он не потерялся
      const nextBtn = thumbs.querySelector('.thumb__remove');
      (nextBtn || (addBtn.hidden ? kindSwitch.inputs[0] : addBtn)).focus();
    });
    return btn;
  }

  function renderPhotos() {
    // Живая привязка: право могло измениться после запуска. true — можно, false — нельзя, null — не известно.
    const canUpload = CAN_UPLOAD_PHOTOS === true;
    const kept = keptExisting();
    const showPending = kind === 'expense';
    photosBlock.hidden = kind !== 'expense' && kept.length === 0;
    addBtn.hidden = kind !== 'expense' || !canUpload;
    fileInput.disabled = !canUpload;
    readOnlyHint.hidden = kind !== 'expense' || CAN_UPLOAD_PHOTOS !== false;
    const items = [];
    let index = 0;
    for (const att of kept) {
      index += 1;
      items.push(
        h(
          'li',
          { class: 'thumb' },
          h('img', {
            class: 'thumb__img',
            src: att.url,
            alt: t('entry.photoAlt', { index }),
            loading: 'lazy',
            decoding: 'async',
            width: 96,
            height: 96,
          }),
          canUpload ? removeButton(t('entry.removePhoto', { index }), () => removed.add(att.id)) : null,
        ),
      );
    }
    if (showPending) {
      for (const item of pending) {
        index += 1;
        const n = index;
        items.push(
          h(
            'li',
            { class: ['thumb', item.promise && 'thumb--processing', item.failed && 'thumb--failed'] },
            item.url
              ? h('img', { class: 'thumb__img', src: item.url, alt: t('entry.photoNewAlt', { index: n }), width: 96, height: 96 })
              : h('span', { class: 'thumb__placeholder', text: t('entry.photosProcessing') }),
            removeButton(t('entry.removePhoto', { index: n }), () => {
              pending = pending.filter((p) => p !== item);
              if (item.url) URL.revokeObjectURL(item.url);
            }),
          ),
        );
      }
    }
    thumbs.replaceChildren(...items);
    thumbs.hidden = items.length === 0;
    addBtn.disabled = kept.length + pending.length >= PHOTO_LIMIT;
  }

  // ---------- удаление записи ----------
  const deleteSlot = h('div', { class: 'dialog__danger' });
  function renderDelete() {
    if (!saved) {
      deleteSlot.replaceChildren();
      deleteSlot.hidden = true;
      return;
    }
    deleteSlot.hidden = false;
    deleteSlot.replaceChildren(
      confirmInline({
        label: t('entry.delete'),
        question: t('entry.deleteQuestion'),
        confirmLabel: t('common.delete'),
        cancelLabel: t('common.keep'),
        onConfirm: async () => {
          setBusy(true);
          try {
            const res = await del(`/api/entries/${encodeURIComponent(saved.id)}`);
            report({ deletedId: saved.id, totals: res && res.totals });
            finished = true;
            dlg.close();
            toast(t('toast.entryDeleted'));
          } finally {
            if (!finished) setBusy(false);
          }
        },
      }),
    );
  }

  // ---------- низ окна ----------
  const general = formError();
  const status = h('p', { class: 'dialog__status', 'aria-live': 'polite' });
  const saveBtn = h('button', { class: 'btn btn--primary', type: 'submit', text: t('common.save') });
  const cancelBtn = h('button', { class: 'btn btn--secondary', type: 'button', text: t('common.cancel') });
  cancelBtn.addEventListener('click', () => {
    if (!dlg.busy) dlg.close();
  });

  const fieldset = h(
    'fieldset',
    { class: 'dialog__fieldset' },
    kindSwitch.root,
    amountField.root,
    descField.root,
    dateField.root,
    photosBlock,
    deleteSlot,
  );
  dlg.body.append(fieldset);
  dlg.foot.append(status, general.el, h('div', { class: 'dialog__actions' }, saveBtn, cancelBtn));

  function setBusy(flag) {
    dlg.setBusy(flag);
    fieldset.disabled = flag;
    saveBtn.disabled = flag;
    cancelBtn.disabled = flag;
    saveBtn.textContent = flag ? t('common.saving') : t('common.save');
  }

  const sameAsSaved = (body) =>
    saved &&
    saved.kind === body.kind &&
    saved.amount === body.amount &&
    saved.date === body.date &&
    saved.description === body.description;

  function validate() {
    for (const f of [amountField, descField, dateField]) f.clearError();
    general.clear();
    let first = null;
    const parsed = parseAmount(amount.input.value);
    if (parsed.error) {
      amountField.setError(t(`errors.${parsed.error}`));
      first = first || amountField;
    }
    const description = descInput.value.trim();
    if (!description) {
      descField.setError(t('errors.description_required'));
      first = first || descField;
    } else if (description.length > DESCRIPTION_MAX) {
      descField.setError(t('errors.description_invalid'));
      first = first || descField;
    }
    const date = dateInput.value;
    if (!isValidDate(date)) {
      dateField.setError(t(date ? 'errors.date_invalid' : 'errors.date_required'));
      first = first || dateField;
    }
    if (first) {
      first.input.focus();
      return null;
    }
    return { kind, amount: parsed.value, date, description };
  }

  // Окно могли закрыть во время сохранения (второй Esc или «назад» на Android не отменяются):
  // тогда ошибку показываем тостом на странице, иначе она осталась бы в закрытом окне.
  function showFailure(message, closedMessage = message) {
    if (dlg.isOpen) general.set(message);
    else toast(closedMessage, { variant: 'error' });
  }

  async function save() {
    const body = validate();
    if (!body) return;
    setBusy(true);
    try {
      // Фото ещё сжимаются — дождаться.
      if (pending.some((p) => p.promise)) {
        status.textContent = t('entry.photosProcessing');
        await Promise.all(pending.map((p) => p.promise).filter(Boolean));
      }

      // 1. Запись.
      if (!sameAsSaved(body)) {
        try {
          const res = saved
            ? await patch(`/api/entries/${encodeURIComponent(saved.id)}`, body)
            : await post(`/api/objects/${encodeURIComponent(objectId)}/entries`, body);
          if (!saved) createdHere = true;
          saved = copyEntry(res.entry);
          report({ entry: saved, totals: res.totals });
          dlg.setTitle(titleText());
          renderDelete();
        } catch (err) {
          setBusy(false); // сначала разблокировать поля — иначе фокус на поле с ошибкой не встанет
          if (dlg.isOpen) showServerError(err, fields, general);
          else toast(errorText(err), { variant: 'error' });
          return;
        }
      }

      // 2. Новые фото — по очереди (только к расходу).
      if (kind === 'expense') {
        const queue = pending.filter((p) => p.blob);
        for (let i = 0; i < queue.length; i += 1) {
          const item = queue[i];
          status.textContent = t('entry.uploading', { index: i + 1, total: queue.length });
          try {
            const res = await uploadPhoto(saved.id, item.blob);
            pending = pending.filter((p) => p !== item);
            URL.revokeObjectURL(item.url);
            saved.attachments.push(res.attachment);
            report({ entry: saved });
            renderPhotos();
          } catch (err) {
            item.failed = true;
            renderPhotos();
            const params = { index: i + 1, total: queue.length, reason: errorText(err) };
            showFailure(t('entry.uploadFailed', params), t('entry.uploadFailedClosed', params));
            return;
          }
        }
      }

      // 3. Убранные фото.
      for (const id of [...removed]) {
        try {
          await del(`/api/attachments/${encodeURIComponent(id)}`);
        } catch (err) {
          if (!err || err.status !== 404) {
            showFailure(t('entry.removeFailed', { reason: errorText(err) }));
            return;
          }
        }
        removed.delete(id);
        saved.attachments = saved.attachments.filter((a) => a.id !== id);
        report({ entry: saved });
        renderPhotos();
      }

      finished = true;
      dlg.close();
      if (createdHere) toast(saved.kind === 'income' ? t('toast.incomeAdded') : t('toast.expenseAdded'));
      else toast(t('toast.entrySaved'));
    } finally {
      status.textContent = '';
      if (!finished && dlg.busy) setBusy(false);
      // кнопка была заблокирована и потеряла фокус — вернуть его в окно
      if (!finished && dlg.isOpen && !dlg.el.contains(document.activeElement)) saveBtn.focus();
    }
  }

  // Право загрузки стало известно (или изменилось), пока окно открыто: перерисовать блок фото.
  // Фокус с исчезнувшей кнопки не теряется — переходит на «Добавить фото» или переключатель вида.
  const offUploadRight = onCanUploadChange(() => {
    if (!dlg.isOpen) return;
    const hadFocus = photosBlock.contains(document.activeElement);
    renderPhotos();
    if (hadFocus && !photosBlock.contains(document.activeElement)) {
      (addBtn.hidden ? kindSwitch.inputs[0] : addBtn).focus();
    }
  });

  dlg.onClose(() => {
    offUploadRight();
    for (const item of pending) if (item.url) URL.revokeObjectURL(item.url);
    pending = [];
  });

  renderPhotos();
  renderDelete();
  dlg.open({ focus: amount.input, returnFocus });
  return dlg;
}
