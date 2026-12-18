// /objects/:id (SPEC §13 «Объект»): шапка объекта, PDF, уравнение остатка,
// две таблицы «Доходы» и «Расходы», для admin — «Доход»/«Расход» и правка записей,
// для клиента — отметки «Новое» / «Изменено» (SPEC §8.1). В демо PDF нет (скачивание в артефакте запрещено).
import { h, icon, mount, uid } from '../dom.js';
import { get, isAbort } from '../api.js';
import { DEMO } from '../config.js';
import { t } from '../i18n/index.js';
import { formatDate, formatMoney, timeOf } from '../format.js';
import { getUser } from '../session.js';
import { navigate } from '../router.js';
import { equation } from '../ui/equation.js';
import { pdfMenu } from '../ui/pdf-menu.js';
import { loading, loadError, notFoundBlock } from '../ui/states.js';
import { openEntryDialog } from '../ui/entry-dialog.js';
import { openObjectDialog } from '../ui/object-dialog.js';
import { openPhotoViewer } from '../ui/photo-viewer.js';
import { toast } from '../ui/toast.js';
import { setTitle, redrawOnLangChange, focusTarget } from './common.js';

function sortEntries(entries) {
  return entries.sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
}

export function objectView(ctx) {
  const user = getUser();
  const admin = user.role === 'admin';
  const objectId = ctx.params.id;
  const state = {
    status: /^\d+$/.test(objectId) ? 'loading' : 'missing',
    object: null,
    entries: [],
    seenAt: null,
    error: null,
    objectsCount: admin ? null : 0, // клиенту «Все объекты» — только при > 1 объекте
  };
  // Обработчики, привязанные к текущей отрисовке (меню PDF слушает document).
  let drawCleanups = [];
  ctx.onCleanup(() => {
    for (const fn of drawCleanups) fn();
    drawCleanups = [];
  });

  async function load() {
    state.status = 'loading';
    draw();
    try {
      const [data, list] = await Promise.all([
        get(`/api/objects/${encodeURIComponent(objectId)}`, { signal: ctx.signal }),
        admin ? null : get('/api/objects', { signal: ctx.signal }).catch((err) => (isAbort(err) ? Promise.reject(err) : null)),
      ]);
      state.object = data.object;
      state.entries = sortEntries([...(data.entries || [])]);
      state.seenAt = data.seenAt || null;
      if (list && Array.isArray(list.objects)) state.objectsCount = list.objects.length;
      state.status = 'ready';
    } catch (err) {
      if (isAbort(err)) return;
      if (err && err.status === 404) state.status = 'missing';
      else {
        state.status = 'error';
        state.error = err;
      }
    }
    if (ctx.isActive()) draw();
  }

  // ---------- изменения из диалогов ----------
  function applyChange({ entry, totals, deletedId }) {
    if (!ctx.isActive() || !state.object) return;
    if (deletedId !== undefined) state.entries = state.entries.filter((e) => e.id !== deletedId);
    if (entry) {
      const i = state.entries.findIndex((e) => e.id === entry.id);
      if (i >= 0) state.entries[i] = entry;
      else state.entries.push(entry);
      sortEntries(state.entries);
    }
    if (totals) state.object = { ...state.object, totals, entriesCount: state.entries.length };
    draw();
  }

  function openEntry(kind, entry, focusKey) {
    openEntryDialog({
      objectId: state.object.id,
      entry,
      kind,
      onChange: applyChange,
      returnFocus: focusTarget(
        entry ? `edit-${entry.id}` : null,
        focusKey,
        `add-${kind}`,
        `bar-${kind}`,
        `ledger-${kind}`,
      ),
    });
  }

  function openEditObject() {
    openObjectDialog({
      object: state.object,
      returnFocus: focusTarget('edit-object'),
      onSaved: (object) => {
        state.object = object;
        if (ctx.isActive()) draw();
        toast(t('toast.objectSaved'));
      },
      onDeleted: () => {
        toast(t('toast.objectDeleted'));
        navigate('/');
      },
    });
  }

  // ---------- отметки «Новое» / «Изменено» ----------
  function markOf(entry) {
    if (admin || !state.seenAt) return null;
    const seen = timeOf(state.seenAt);
    if (!(timeOf(entry.updatedAt) > seen)) return null;
    return timeOf(entry.createdAt) > seen ? 'new' : 'changed';
  }

  // ---------- таблицы ----------
  function addButton(kind, place) {
    const income = kind === 'income';
    const button = h(
      'button',
      {
        class: ['btn', income ? 'btn--income' : 'btn--expense', place === 'bar' && 'action-bar__btn'],
        type: 'button',
        dataset: { focusKey: `${place}-${kind}` },
      },
      icon(income ? 'plus' : 'minus'),
      t(income ? 'ledger.addIncome' : 'ledger.addExpense'),
    );
    button.addEventListener('click', () => openEntry(kind, null, `${place}-${kind}`));
    return button;
  }

  function entryRow(entry, { photosCol }) {
    const mark = markOf(entry);
    const descId = uid('desc');
    const photos = Array.isArray(entry.attachments) ? entry.attachments : [];
    let photoButton = null;
    if (photos.length > 0) {
      photoButton = h(
        'button',
        {
          class: 'photo-badge',
          type: 'button',
          'aria-label': t('ledger.photos', { count: photos.length }),
          'aria-describedby': descId,
          dataset: { focusKey: `photos-${entry.id}` },
        },
        icon('receipt', 'icon photo-badge__icon'),
        h('span', { class: 'photo-badge__count', 'aria-hidden': 'true', text: String(photos.length) }),
      );
      photoButton.addEventListener('click', () =>
        openPhotoViewer({ entry, returnFocus: focusTarget(`photos-${entry.id}`) }),
      );
    }

    let editCell = null;
    if (admin) {
      const editButton = h(
        'button',
        {
          class: 'ledger__edit',
          type: 'button',
          'aria-label': t('ledger.editEntry'),
          'aria-describedby': descId,
          dataset: { focusKey: `edit-${entry.id}` },
        },
        icon('pencil', 'icon ledger__edit-icon'),
      );
      editButton.addEventListener('click', () => openEntry(entry.kind, entry));
      editCell = h('td', { class: 'ledger__cell ledger__cell--actions', role: 'cell' }, editButton);
    }

    return h(
      'tr',
      { class: ['ledger__row', mark && 'ledger__row--marked', admin && 'ledger__row--editable'], role: 'row' },
      h('td', { class: 'ledger__cell ledger__cell--date', role: 'cell', text: formatDate(entry.date) }),
      h(
        'td',
        { class: 'ledger__cell ledger__cell--desc', role: 'cell' },
        h('span', { class: 'ledger__text', id: descId, text: entry.description }),
        mark ? h('span', { class: ['mark', `mark--${mark}`], text: t(mark === 'new' ? 'ledger.new' : 'ledger.changed') }) : null,
      ),
      photosCol ? h('td', { class: 'ledger__cell ledger__cell--photos', role: 'cell' }, photoButton) : null,
      h('td', { class: 'ledger__cell ledger__cell--amount', role: 'cell', text: formatMoney(entry.amount) }),
      editCell,
    );
  }

  function ledger(kind) {
    const income = kind === 'income';
    const entries = state.entries.filter((e) => e.kind === kind);
    const total = income ? state.object.totals.income : state.object.totals.expense;
    const titleId = uid('ledger');
    const photosCol = !income || entries.some((e) => e.attachments && e.attachments.length > 0);

    const head = h(
      'div',
      { class: 'ledger__head' },
      h(
        'h2',
        { class: 'ledger__title', id: titleId, tabIndex: -1, dataset: { focusKey: `ledger-${kind}` } },
        h('span', { class: 'ledger__name', text: t(income ? 'ledger.income' : 'ledger.expense') }),
        ' ',
        h('span', { class: 'ledger__total', text: formatMoney(total) }),
      ),
      admin ? addButton(kind, 'add') : null,
    );

    let body;
    if (entries.length === 0) {
      let text;
      if (!admin) text = t('ledger.emptyClient');
      else text = income ? t('ledger.emptyIncomeAdmin') : t('ledger.emptyExpenseAdmin');
      body = h('p', { class: 'ledger__empty', text });
    } else {
      const th = (key, extra, hidden = false) =>
        h(
          'th',
          { class: ['ledger__th', extra], role: 'columnheader', scope: 'col' },
          hidden ? h('span', { class: 'visually-hidden', text: t(key) }) : t(key),
        );
      body = h(
        'table',
        {
          class: ['ledger__table', photosCol && 'ledger__table--photos', admin && 'ledger__table--actions'],
          role: 'table',
          'aria-labelledby': titleId,
        },
        h(
          'thead',
          { class: 'ledger__thead', role: 'rowgroup' },
          h(
            'tr',
            { class: 'ledger__row ledger__row--head', role: 'row' },
            th('ledger.col.date', 'ledger__th--date'),
            th('ledger.col.description', 'ledger__th--desc'),
            photosCol ? th('ledger.col.photos', 'ledger__th--photos', true) : null,
            th('ledger.col.amount', 'ledger__th--amount'),
            admin ? th('ledger.col.actions', 'ledger__th--actions', true) : null,
          ),
        ),
        h('tbody', { role: 'rowgroup' }, entries.map((entry) => entryRow(entry, { photosCol }))),
      );
    }

    return h(
      'section',
      { class: ['ledger', `ledger--${kind}`], 'aria-labelledby': titleId },
      head,
      body,
    );
  }

  // ---------- страница ----------
  function objectHead() {
    const object = state.object;
    const hasPhotos = state.entries.some((e) => e.attachments && e.attachments.length > 0);
    const actions = [];
    if (!DEMO) {
      actions.push(
        pdfMenu({
          objectId: object.id,
          hasPhotos,
          onCleanup: (fn) => drawCleanups.push(fn),
        }),
      );
    }
    if (admin) {
      const edit = h(
        'button',
        { class: 'btn btn--secondary', type: 'button', dataset: { focusKey: 'edit-object' } },
        icon('pencil'),
        t('object.edit'),
      );
      edit.addEventListener('click', openEditObject);
      actions.push(edit);
    }

    const meta = [];
    if (object.address) meta.push(h('p', { class: 'object-head__meta', text: object.address }));
    if (admin) {
      meta.push(
        h(
          'p',
          { class: 'object-head__meta' },
          object.client
            ? t('object.client', { name: object.client.name })
            : h('span', { class: 'muted', text: t('object.noClient') }),
        ),
      );
    }
    if (object.status === 'done') {
      meta.push(h('p', { class: 'object-head__meta' }, h('span', { class: 'mark mark--done', text: t('object.statusDone') })));
    }

    return h(
      'div',
      { class: 'object-head' },
      h('div', { class: 'object-head__text' }, h('h1', { class: 'page-title', text: object.title }), meta),
      h('div', { class: 'object-head__actions' }, actions),
    );
  }

  function draw() {
    for (const fn of drawCleanups) fn();
    drawCleanups = [];

    if (state.status === 'missing') {
      setTitle(t('object.notFound'));
      mount(ctx.root, notFoundBlock({ title: t('object.notFound'), text: t('object.notFoundText') }));
      return;
    }

    const showBack = admin || state.objectsCount > 1;
    const back = showBack ? h('a', { class: 'back-link', href: '/', text: t('object.back') }) : null;

    if (state.status === 'loading' || state.status === 'error') {
      setTitle(t('title.object'));
      mount(
        ctx.root,
        h(
          'div',
          { class: 'page' },
          back,
          state.status === 'loading' ? loading() : loadError(state.error, load),
        ),
      );
      return;
    }

    setTitle(state.object.title);
    const page = h(
      'div',
      { class: ['page', 'page--object', admin && 'page--with-bar'] },
      back,
      objectHead(),
      equation(state.object.totals, { forClient: !admin }),
      h('div', { class: 'ledgers' }, ledger('expense'), ledger('income')),
      admin
        ? h(
            'div',
            { class: 'action-bar', role: 'group', 'aria-label': t('ledger.actions') },
            addButton('income', 'bar'),
            addButton('expense', 'bar'),
          )
        : null,
    );
    mount(ctx.root, page);
  }

  redrawOnLangChange(ctx, draw);
  if (state.status === 'loading') load();
  else draw();
}
