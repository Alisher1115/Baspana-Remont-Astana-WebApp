// «/» — список объектов (SPEC §13 «Объекты»).
// admin: все объекты, «Новый объект», «В работе / Завершённые / Все», поиск.
// client: 1 объект → сразу его страница; 0 → пустое состояние; > 1 → список своих.
import { h, icon, mount, uid } from '../dom.js';
import { get, isAbort } from '../api.js';
import { t } from '../i18n/index.js';
import { formatDate, formatMoney, searchKey } from '../format.js';
import { getUser } from '../session.js';
import { navigate } from '../router.js';
import { loading, loadError, emptyWithLogo } from '../ui/states.js';
import { segmented } from '../ui/form.js';
import { openObjectDialog } from '../ui/object-dialog.js';
import { toast } from '../ui/toast.js';
import { setTitle, redrawOnLangChange, focusTarget } from './common.js';

const FILTERS = ['active', 'done', 'all'];

export function objectsView(ctx) {
  const user = getUser();
  const admin = user.role === 'admin';
  const state = { status: 'loading', objects: [], error: null, filter: 'active', query: '' };
  let listSlot = null;
  let listStatus = null;

  async function load() {
    state.status = 'loading';
    draw();
    try {
      const data = await get('/api/objects', { signal: ctx.signal });
      state.objects = (data && data.objects) || [];
      state.status = 'ready';
      // Клиент с одним объектом сразу попадает на его страницу.
      if (!admin && state.objects.length === 1) {
        navigate(`/objects/${state.objects[0].id}`, { replace: true });
        return;
      }
    } catch (err) {
      if (isAbort(err)) return;
      state.status = 'error';
      state.error = err;
    }
    if (ctx.isActive()) draw();
  }

  // ---------- строки ----------
  function headCell(key, extra) {
    return h('th', { class: ['list-table__th', extra], role: 'columnheader', scope: 'col', text: t(key) });
  }

  function objectRow(object) {
    const unseen = !admin && object.unseenCount > 0;
    const negative = object.totals.balance < 0;
    const cells = [
      h(
        'td',
        { class: 'list-table__cell list-table__cell--title', role: 'cell' },
        h('a', {
          class: 'list-table__link',
          href: `/objects/${object.id}`,
          dataset: { focusKey: `object-${object.id}` },
          text: object.title,
        }),
        object.address ? h('span', { class: 'list-table__sub', text: object.address }) : null,
        unseen || object.status === 'done'
          ? h(
              'span',
              { class: 'list-table__marks' },
              unseen ? h('span', { class: 'mark mark--new', text: t('objects.unseen', { count: object.unseenCount }) }) : null,
              object.status === 'done' ? h('span', { class: 'mark mark--done', text: t('objects.statusDone') }) : null,
            )
          : null,
      ),
      admin
        ? h(
            'td',
            { class: 'list-table__cell list-table__cell--client', role: 'cell' },
            object.client
              ? h('span', { text: object.client.name })
              : h('span', { class: 'muted', text: t('objects.noClient') }),
          )
        : null,
      h('td', { class: 'list-table__cell list-table__cell--num list-table__cell--income', role: 'cell', text: formatMoney(object.totals.income) }),
      h('td', { class: 'list-table__cell list-table__cell--num list-table__cell--expense', role: 'cell', text: formatMoney(object.totals.expense) }),
      h(
        'td',
        { class: ['list-table__cell list-table__cell--num list-table__cell--balance', negative && 'is-negative'], role: 'cell' },
        h('span', { class: 'list-table__money', text: formatMoney(object.totals.balance) }),
        h('span', { class: 'list-table__caption', text: negative ? t('eq.overspent') : t('eq.balance') }),
      ),
      h(
        'td',
        { class: 'list-table__cell list-table__cell--last', role: 'cell' },
        object.lastEntryDate
          ? formatDate(object.lastEntryDate)
          : h('span', { class: 'muted', text: t('objects.noEntries') }),
      ),
    ];
    return h('tr', { class: 'list-table__row', role: 'row' }, cells);
  }

  function objectsTable(objects) {
    return h(
      'table',
      { class: ['list-table', 'list-table--objects', admin ? 'list-table--admin' : 'list-table--client'], role: 'table' },
      h(
        'thead',
        { class: 'list-table__head', role: 'rowgroup' },
        h(
          'tr',
          { class: 'list-table__row list-table__row--head', role: 'row' },
          headCell('objects.col.object'),
          admin ? headCell('objects.col.client') : null,
          headCell('objects.col.income', 'list-table__th--num list-table__th--income'),
          headCell('objects.col.expense', 'list-table__th--num list-table__th--expense'),
          headCell('objects.col.balance', 'list-table__th--num'),
          headCell('objects.col.last', 'list-table__th--last'),
        ),
      ),
      h('tbody', { role: 'rowgroup' }, objects.map(objectRow)),
    );
  }

  // ---------- admin: фильтр и поиск ----------
  function visibleObjects() {
    let list = state.objects;
    if (state.filter !== 'all') list = list.filter((o) => o.status === state.filter);
    const q = searchKey(state.query.trim());
    if (q) {
      list = list.filter((o) =>
        [o.title, o.address, o.client ? o.client.name : ''].some((value) => searchKey(value).includes(q)),
      );
    }
    return list;
  }

  function drawList() {
    if (!listSlot) return;
    const list = visibleObjects();
    // Итог поиска — коротко для экранного диктора, без зачитывания всей таблицы.
    if (listStatus) listStatus.textContent = state.query.trim() ? t('objects.found', { count: list.length }) : '';
    if (list.length > 0) {
      listSlot.replaceChildren(objectsTable(list));
      return;
    }
    let text;
    if (state.query.trim()) text = t('objects.noResults');
    else if (state.filter === 'active') text = t('objects.emptyActive');
    else text = t('objects.emptyDone');
    listSlot.replaceChildren(h('p', { class: 'list-empty', text }));
  }

  function openNew() {
    openObjectDialog({
      returnFocus: focusTarget('new-object'),
      onSaved: (object) => {
        toast(t('toast.objectCreated'));
        navigate(`/objects/${object.id}`);
      },
    });
  }

  function adminPage() {
    const counts = {
      active: state.objects.filter((o) => o.status === 'active').length,
      done: state.objects.filter((o) => o.status === 'done').length,
      all: state.objects.length,
    };
    const newBtn = h(
      'button',
      { class: 'btn btn--primary', type: 'button', dataset: { focusKey: 'new-object' } },
      icon('plus'),
      t('objects.new'),
    );
    newBtn.addEventListener('click', openNew);

    const head = h(
      'div',
      { class: 'page-head' },
      h(
        'h1',
        { class: 'page-title' },
        t('objects.title'),
        state.status === 'ready' ? h('span', { class: 'page-title__count', text: String(counts.all) }) : null,
      ),
      h('div', { class: 'page-head__actions' }, newBtn),
    );

    if (state.status === 'loading') return [head, loading()];
    if (state.status === 'error') return [head, loadError(state.error, load)];
    if (state.objects.length === 0) {
      return [head, emptyWithLogo({ text: t('objects.empty'), headingLevel: 'h2' })];
    }

    const filter = segmented({
      legend: t('objects.filter'),
      className: 'segmented--filter',
      value: state.filter,
      options: FILTERS.map((value) => ({ value, label: t(`objects.filter.${value}`), count: counts[value] })),
      onChange: (value) => {
        state.filter = value;
        drawList();
      },
    });
    filter.inputs.forEach((input, i) => {
      input.dataset.focusKey = `filter-${FILTERS[i]}`;
    });

    const searchId = uid('search');
    const search = h('input', {
      class: 'input input--search',
      type: 'search',
      id: searchId,
      value: state.query,
      placeholder: t('objects.searchPlaceholder'),
      autocomplete: 'off',
      enterKeyHint: 'search',
      dataset: { focusKey: 'objects-search' },
      on: {
        input: (e) => {
          state.query = e.target.value;
          drawList();
        },
      },
    });
    const toolbar = h(
      'div',
      { class: 'toolbar' },
      filter.root,
      h(
        'div',
        { class: 'toolbar__search' },
        h('label', { class: 'visually-hidden', htmlFor: searchId, text: t('objects.search') }),
        search,
      ),
    );
    listSlot = h('div', { class: 'list-slot' });
    listStatus = h('p', { class: 'visually-hidden', role: 'status' });
    drawList();
    return [head, toolbar, listStatus, listSlot];
  }

  function clientPage() {
    const head = h('div', { class: 'page-head' }, h('h1', { class: 'page-title', text: t('objects.title') }));
    if (state.status === 'loading') return [head, loading()];
    if (state.status === 'error') return [head, loadError(state.error, load)];
    if (state.objects.length === 0) {
      return [emptyWithLogo({ title: t('objects.clientEmptyTitle'), text: t('objects.clientEmpty') })];
    }
    return [head, objectsTable(state.objects)];
  }

  function draw() {
    setTitle(t('title.objects'));
    listSlot = null;
    listStatus = null;
    mount(ctx.root, h('div', { class: 'page' }, admin ? adminPage() : clientPage()));
  }

  redrawOnLangChange(ctx, draw);
  load();
}
