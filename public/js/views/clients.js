// /clients (admin, SPEC §13 «Клиенты»): имя, телефон, как входит, письма, объекты.
// В демо входа и писем нет — колонок «Как входит» и «Письма» тоже (там всегда было бы одно и то же).
import { h, icon, mount } from '../dom.js';
import { get, isAbort } from '../api.js';
import { DEMO } from '../config.js';
import { t } from '../i18n/index.js';
import { formatTimestamp } from '../format.js';
import { loading, loadError, emptyWithLogo } from '../ui/states.js';
import { openClientDialog, providerName, lastLoginText } from '../ui/client-dialog.js';
import { setTitle, redrawOnLangChange, focusTarget } from './common.js';

export function clientsView(ctx) {
  const state = { status: 'loading', clients: [], error: null };

  async function load({ quiet = false } = {}) {
    if (!quiet) {
      state.status = 'loading';
      draw();
    }
    try {
      const data = await get('/api/clients', { signal: ctx.signal });
      state.clients = (data && data.clients) || [];
      state.status = 'ready';
    } catch (err) {
      if (isAbort(err)) return;
      if (quiet && state.status === 'ready') return; // список уже на экране — оставляем его
      state.status = 'error';
      state.error = err;
    }
    if (ctx.isActive()) draw();
  }

  function openDialog(client) {
    let dirty = false;
    const dlg = openClientDialog({
      client,
      returnFocus: focusTarget(client ? `client-${client.id}` : null, 'new-client'),
      onChanged: () => {
        dirty = true;
      },
    });
    dlg.onClose(() => {
      if (dirty && ctx.isActive()) load({ quiet: true });
    });
  }

  function loginCell(client) {
    const lines = (client.identities || []).map((identity) => {
      const provider = providerName(identity.provider);
      return h('span', { class: 'list-table__line', text: identity.label ? `${provider}: ${identity.label}` : provider });
    });
    // Когда и как входил последний раз: по ссылке или через Google (или «Ещё не входил(а)»).
    lines.push(h('span', { class: 'list-table__line muted', text: lastLoginText(client) }));
    if (client.invite && client.invite.expiresAt) {
      lines.push(
        h('span', {
          class: 'list-table__line muted',
          text: t('clients.inviteActive', { date: formatTimestamp(client.invite.expiresAt) }),
        }),
      );
    }
    return lines;
  }

  function mailText(client) {
    if (!client.notify) return { text: t('clients.mailOff'), muted: true };
    if (!client.notifyEmail) return { text: t('clients.noMail'), muted: true };
    return { text: client.notifyEmail, muted: false };
  }

  function clientRow(client) {
    const mail = DEMO ? null : mailText(client);
    const open = h('button', {
      class: 'list-table__link',
      type: 'button',
      dataset: { focusKey: `client-${client.id}` },
      text: client.name,
    });
    open.addEventListener('click', () => openDialog(client));
    return h(
      'tr',
      { class: 'list-table__row', role: 'row' },
      h(
        'td',
        { class: 'list-table__cell list-table__cell--title', role: 'cell' },
        open,
        client.phone ? h('span', { class: 'list-table__sub list-table__sub--mobile', text: client.phone }) : null,
      ),
      h(
        'td',
        { class: 'list-table__cell list-table__cell--phone', role: 'cell' },
        client.phone ? client.phone : h('span', { class: 'muted', text: t('clients.noPhone') }),
      ),
      DEMO ? null : h('td', { class: 'list-table__cell list-table__cell--login', role: 'cell' }, loginCell(client)),
      DEMO
        ? null
        : h(
            'td',
            { class: 'list-table__cell list-table__cell--mail', role: 'cell' },
            h('span', { class: mail.muted ? 'muted' : 'list-table__email', text: mail.text }),
          ),
      h(
        'td',
        { class: 'list-table__cell list-table__cell--num list-table__cell--count', role: 'cell' },
        h('span', { class: 'list-table__count-desktop', text: String(client.objectsCount) }),
        h('span', { class: 'list-table__count-mobile', text: t('clients.objectsCount', { count: client.objectsCount }) }),
      ),
    );
  }

  function table() {
    const th = (key, extra) =>
      h('th', { class: ['list-table__th', extra], role: 'columnheader', scope: 'col', text: t(key) });
    return h(
      'table',
      { class: ['list-table', 'list-table--clients', DEMO && 'list-table--clients-short'], role: 'table' },
      h(
        'thead',
        { class: 'list-table__head', role: 'rowgroup' },
        h(
          'tr',
          { class: 'list-table__row list-table__row--head', role: 'row' },
          th('clients.col.name'),
          th('clients.col.phone', 'list-table__th--phone'),
          DEMO ? null : th('clients.col.login'),
          DEMO ? null : th('clients.col.mail'),
          th('clients.col.objects', 'list-table__th--num'),
        ),
      ),
      h('tbody', { role: 'rowgroup' }, state.clients.map(clientRow)),
    );
  }

  function draw() {
    setTitle(t('title.clients'));
    const newBtn = h(
      'button',
      { class: 'btn btn--primary', type: 'button', dataset: { focusKey: 'new-client' } },
      icon('plus'),
      t('clients.new'),
    );
    newBtn.addEventListener('click', () => openDialog(null));
    const head = h(
      'div',
      { class: 'page-head' },
      h(
        'h1',
        { class: 'page-title' },
        t('clients.title'),
        state.status === 'ready' ? h('span', { class: 'page-title__count', text: String(state.clients.length) }) : null,
      ),
      h('div', { class: 'page-head__actions' }, newBtn),
    );

    let body;
    if (state.status === 'loading') body = loading();
    else if (state.status === 'error') body = loadError(state.error, () => load());
    else if (state.clients.length === 0) body = emptyWithLogo({ text: t('clients.empty'), headingLevel: 'h2' });
    else body = table();

    mount(ctx.root, h('div', { class: 'page' }, head, body));
  }

  redrawOnLangChange(ctx, draw);
  load();
}
