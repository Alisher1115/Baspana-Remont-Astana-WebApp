// Письмо-сводка клиенту об изменениях записей (§8.2). Схлопывание событий делает бэкенд;
// здесь — только текст и HTML на языке клиента, все данные экранированы.
// Оформление — цвета логотипа, как в кабинете и PDF: бордовая и золотая линии сверху, итоги в кремовом
// поле с золотой рамкой, «Остаток» — золотая строка. Стили — в атрибутах style (так надёжнее в почтовых
// программах); веб-шрифтов нет: Montserrat, если установлен, иначе системный.
import { t, formatMoney, formatDate, normalizeLang } from '../i18n/index.js';

const C = {
  black: '#000000',
  ink2: '#5C524E', // второстепенный текст, 7.6:1 к белому
  line: '#E6DACB', // тонкие разделители
  burgundy: '#7A1C25', // бордовый логотипа: суммы расходов, кнопка, перерасход
  gold: '#E5B352', // золото логотипа: строка «Остаток» (чёрный текст)
  goldDeep: '#C8902A', // золотая линия, рамка итогов, ромбы
  cream: '#F7EEDF', // поле итогов
  white: '#FFFFFF',
};
const FONT = "Montserrat, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";
/** Полоса-линейка заданной высоты и цвета (вёрстка писем — таблицами). */
const rule = (height, color) =>
  `<tr><td height="${height}" bgcolor="${color}" style="height:${height}px;line-height:${height}px;font-size:0;background:${color};">&nbsp;</td></tr>`;
const gap = (height) => `<tr><td height="${height}" style="height:${height}px;line-height:${height}px;font-size:0;">&nbsp;</td></tr>`;
const MINUS = '\u2212';

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Только http(s)-ссылки; всё прочее → '#'. */
function safeUrl(url) {
  const s = String(url ?? '');
  return /^https?:\/\//i.test(s) ? s : '#';
}

function oneLine(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function trimSlash(url) {
  return String(url ?? '').replace(/\/+$/, '');
}

/** Части строки записи: знак и сумма, описание, дата, фото. */
function entryParts(lang, entry, { withPhotos = true } = {}) {
  const e = entry || {};
  const expense = e.kind === 'expense';
  const photos = Math.max(0, Math.trunc(Number(e.photos) || 0));
  return {
    expense,
    amount: `${expense ? MINUS : '+'} ${formatMoney(Math.abs(Number(e.amount) || 0))}`,
    description: oneLine(e.description),
    date: formatDate(e.date),
    photos: withPhotos && photos > 0 ? t(lang, 'mail.photos', { count: photos }) : '',
  };
}

/** «+ 2 500 000 ₸ — Предоплата, 18.12.2026 (2 фото)» */
function entryText(lang, entry, opts) {
  const p = entryParts(lang, entry, opts);
  return `${p.amount} — ${p.description}, ${p.date}${p.photos ? ` (${p.photos})` : ''}`;
}

function entryHtml(lang, entry, { muted = false, strike = false, ...opts } = {}) {
  const p = entryParts(lang, entry, opts);
  const color = muted ? C.ink2 : p.expense ? C.burgundy : C.black;
  const deco = strike ? 'text-decoration:line-through;' : '';
  const textColor = muted ? C.ink2 : C.black;
  return (
    `<span style="white-space:nowrap;font-weight:700;color:${color};${deco}">${escapeHtml(p.amount)}</span>` +
    `<span style="color:${textColor};${deco}"> — ${escapeHtml(p.description)}, ` +
    `<span style="white-space:nowrap;">${escapeHtml(p.date)}</span>` +
    `${p.photos ? ` (${escapeHtml(p.photos)})` : ''}</span>`
  );
}

function changeText(lang, ch) {
  switch (ch?.type) {
    case 'created':
      return entryText(lang, ch.entry);
    case 'updated':
      return t(lang, 'mail.updated', { before: entryText(lang, ch.before), after: entryText(lang, ch.entry) });
    case 'deleted':
      return t(lang, 'mail.deleted', { entry: entryText(lang, ch.entry) });
    case 'photos': {
      const count = Math.max(1, Math.trunc(Number(ch.photos) || 0));
      return t(lang, 'mail.photosAdded', { count, entry: entryText(lang, ch.entry, { withPhotos: false }) });
    }
    default:
      return '';
  }
}

function changeHtml(lang, ch) {
  const label = (s) => `<span style="font-weight:700;color:${C.black};">${escapeHtml(s)}</span> `;
  switch (ch?.type) {
    case 'created':
      return entryHtml(lang, ch.entry);
    case 'updated':
      return (
        `${label(t(lang, 'mail.updated.label'))}` +
        `<span style="color:${C.ink2};">${escapeHtml(t(lang, 'mail.updated.before'))}</span> ` +
        `${entryHtml(lang, ch.before, { muted: true })}` +
        ` <span style="color:${C.ink2};">→ ${escapeHtml(t(lang, 'mail.updated.after'))}</span> ` +
        `${entryHtml(lang, ch.entry)}`
      );
    case 'deleted':
      return `${label(t(lang, 'mail.deleted.label'))}${entryHtml(lang, ch.entry, { muted: true, strike: true })}`;
    case 'photos': {
      const count = Math.max(1, Math.trunc(Number(ch.photos) || 0));
      return `${label(t(lang, 'mail.photosAdded.label', { count }))}${entryHtml(lang, ch.entry, { withPhotos: false })}`;
    }
    default:
      return '';
  }
}

function totalsOf(obj) {
  const income = Math.round(Number(obj?.totals?.income) || 0);
  const expense = Math.round(Number(obj?.totals?.expense) || 0);
  const b = Number(obj?.totals?.balance);
  return { income, expense, balance: Number.isFinite(b) ? Math.round(b) : income - expense };
}

function objectHtml(lang, obj, base) {
  const tot = totalsOf(obj);
  const over = tot.balance < 0;
  const url = `${base}/objects/${encodeURIComponent(String(obj.id))}`;
  const changes = (obj.changes || []).map((ch) => changeHtml(lang, ch)).filter(Boolean);
  const address = oneLine(obj.address);
  const row = (label, value, { bg = C.cream, color = C.black, bold = false, valueColor = color } = {}) =>
    `<tr>` +
    `<td style="padding:8px 12px;background:${bg};color:${color};font-size:15px;${bold ? 'font-weight:700;' : ''}">${escapeHtml(label)}</td>` +
    `<td align="right" style="padding:8px 12px;background:${bg};color:${valueColor};font-size:15px;font-weight:700;white-space:nowrap;">${escapeHtml(value)}</td>` +
    `</tr>`;
  return [
    `<tr><td style="padding:20px 0 0;border-top:1px solid ${C.line};">`,
    `<div style="font-size:19px;line-height:1.3;font-weight:700;color:${C.black};">${escapeHtml(oneLine(obj.title))}</div>`,
    address ? `<div style="font-size:14px;line-height:1.4;color:${C.ink2};padding-top:2px;">${escapeHtml(address)}</div>` : '',
    changes.length
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;">` +
        changes
          .map(
            (h) =>
              `<tr><td style="padding:8px 0;border-bottom:1px solid ${C.line};font-size:15px;line-height:1.45;color:${C.black};">${h}</td></tr>`,
          )
          .join('') +
        `</table>`
      : '',
    `<div style="font-size:14px;color:${C.ink2};padding:16px 0 6px;">${escapeHtml(t(lang, 'mail.totals'))}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.cream}" style="border:1px solid ${C.goldDeep};border-collapse:separate;background:${C.cream};">`,
    row(t(lang, 'totals.income'), formatMoney(tot.income)),
    row(t(lang, 'totals.expense'), formatMoney(tot.expense), { valueColor: C.burgundy }),
    over
      ? row(`${t(lang, 'totals.balance')} (${t(lang, 'totals.overspend').toLowerCase()})`, formatMoney(tot.balance), {
          bg: C.burgundy,
          color: C.white,
          bold: true,
        })
      : row(t(lang, 'totals.balance'), formatMoney(tot.balance), { bg: C.gold, bold: true }),
    `</table>`,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 22px;">`,
    `<tr><td align="center" bgcolor="${C.burgundy}" style="border-radius:6px;background:${C.burgundy};">`,
    `<a href="${escapeHtml(safeUrl(url))}" target="_blank" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:16px;font-weight:700;line-height:1.2;color:${C.white};text-decoration:none;border-radius:6px;">${escapeHtml(t(lang, 'mail.open'))}</a>`,
    `</td></tr></table>`,
    `</td></tr>`,
  ].join('\n');
}

function objectText(lang, obj, base) {
  const tot = totalsOf(obj);
  const lines = [oneLine(obj.title)];
  const address = oneLine(obj.address);
  if (address) lines.push(address);
  lines.push('');
  for (const ch of obj.changes || []) {
    const s = changeText(lang, ch);
    if (s) lines.push(s);
  }
  lines.push('');
  lines.push(`${t(lang, 'mail.totals')}:`);
  lines.push(`${t(lang, 'totals.income')}: ${formatMoney(tot.income)}`);
  lines.push(`${t(lang, 'totals.expense')}: ${formatMoney(tot.expense)}`);
  const balanceLabel =
    tot.balance < 0
      ? `${t(lang, 'totals.balance')} (${t(lang, 'totals.overspend').toLowerCase()})`
      : t(lang, 'totals.balance');
  lines.push(`${balanceLabel}: ${formatMoney(tot.balance)}`);
  lines.push('');
  lines.push(`${t(lang, 'mail.open')}: ${base}/objects/${encodeURIComponent(String(obj.id))}`);
  return lines.join('\n');
}

/**
 * renderDigestEmail({ lang, clientName, objects, publicUrl, unsubscribeUrl, senderEmail? }) → { subject, text, html }
 * objects: [{ id, title, address, totals: {income, expense, balance}, changes: [...] }] — см. контракт.
 * senderEmail — адрес From письма: внизу строка «Чтобы письма не попадали в «Спам», добавьте … в контакты.»
 * (новый ящик Gmail-получатели поначалу отправляют в «Спам»). Не задан — строки нет.
 */
export function renderDigestEmail({ lang, clientName, objects, publicUrl, unsubscribeUrl, senderEmail } = {}) {
  const L = normalizeLang(lang);
  const list = Array.isArray(objects) ? objects : [];
  const base = trimSlash(publicUrl);
  const name = oneLine(clientName);

  const subject =
    list.length === 1
      ? t(L, 'mail.subject.one', { title: oneLine(list[0].title) })
      : t(L, 'mail.subject.many');
  const greeting = name ? t(L, 'mail.greeting', { name }) : t(L, 'mail.greetingNoName');
  const intro = t(L, list.length === 1 ? 'mail.intro.one' : 'mail.intro.many');
  const unsub = unsubscribeUrl ? String(unsubscribeUrl) : '';
  const sender = oneLine(senderEmail);
  const contactHint = sender ? t(L, 'mail.addContact', { email: sender }) : '';

  // --- текст ---
  const text = [
    greeting,
    '',
    intro,
    '',
    list.map((o) => objectText(L, o, base)).join('\n\n----------\n\n'),
    '',
    '--',
    t(L, 'mail.automatic'),
    ...(contactHint ? [contactHint] : []),
    unsub ? `${t(L, 'mail.unsubscribe.question')} ${t(L, 'mail.unsubscribe.link')}: ${unsub}` : '',
    '',
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');

  // --- HTML ---
  const html = [
    '<!DOCTYPE html>',
    `<html lang="${L}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    '<meta name="supported-color-schemes" content="light">',
    `<title>${escapeHtml(subject)}</title>`,
    '</head>',
    `<body style="margin:0;padding:0;background:${C.white};color:${C.black};">`,
    // Прехедер (строка-превью в списке писем) скрыт display:none, без белого текста на белом:
    // «невидимый» текст фильтры спама (rspamd, SpamAssassin) считают признаком спама.
    `<div style="display:none;mso-hide:all;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(t(L, 'mail.preheader'))}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.white}" style="background:${C.white};">`,
    `<tr><td align="center" style="padding:20px 14px;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;font-family:${FONT};color:${C.black};">`,
    rule(6, C.burgundy),
    gap(3),
    rule(1, C.goldDeep),
    `<tr><td style="padding:16px 0 4px;font-size:18px;font-weight:800;letter-spacing:0.2px;color:${C.burgundy};">` +
      `<span style="color:${C.goldDeep};font-size:12px;vertical-align:2px;">&#9670;</span>&nbsp;${escapeHtml(t(L, 'brand'))}</td></tr>`,
    `<tr><td style="padding:14px 0 4px;font-size:16px;line-height:1.5;color:${C.black};">${escapeHtml(greeting)}</td></tr>`,
    `<tr><td style="padding:0 0 18px;font-size:16px;line-height:1.5;color:${C.black};">${escapeHtml(intro)}</td></tr>`,
    ...list.map((o) => objectHtml(L, o, base)),
    `<tr><td style="padding:16px 0 0;border-top:1px solid ${C.line};font-size:13px;line-height:1.5;color:${C.ink2};">`,
    escapeHtml(t(L, 'mail.automatic')),
    contactHint ? `<br>${escapeHtml(contactHint)}` : '',
    unsub
      ? `<br>${escapeHtml(t(L, 'mail.unsubscribe.question'))} <a href="${escapeHtml(safeUrl(unsub))}" target="_blank" style="color:${C.burgundy};text-decoration:underline;">${escapeHtml(t(L, 'mail.unsubscribe.link'))}</a>`
      : '',
    `</td></tr>`,
    `</table>`,
    `</td></tr>`,
    `</table>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');

  return { subject, text, html };
}
