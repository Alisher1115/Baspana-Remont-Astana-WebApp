// Ссылка-приглашение: поле только для чтения, «Скопировать», «Отправить в WhatsApp».
import { h, icon, uid } from '../dom.js';
import { t, isLang } from '../i18n/index.js';
import { toast } from './toast.js';

/**
 * Цифры телефона для wa.me (код страны + номер). Казахстанские записи:
 * «8 701 …» (11 цифр) и «701 123 45 67» / «(701) 123-45-67» (10 цифр, без кода) → «7 701 …».
 */
export function whatsappDigits(phone) {
  let digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('8')) digits = `7${digits.slice(1)}`;
  else if (digits.length === 10 && digits.startsWith('7')) digits = `7${digits}`;
  return digits;
}

/** Текст сообщения — на языке клиента (SPEC §13). */
export function whatsappUrl({ name, phone, url, lang }) {
  const text = t('invite.whatsapp', { name, url }, isLang(lang) ? lang : undefined);
  const digits = whatsappDigits(phone);
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

async function copyText(text, input) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // ниже — запасной способ
    }
  }
  input.focus();
  input.select();
  input.setSelectionRange(0, input.value.length);
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

/** invite = { url, expiresAt }; client = { name, phone, lang } */
export function invitePanel(invite, client) {
  const inputId = uid('invite');
  const input = h('input', {
    class: 'input invite__url',
    id: inputId,
    type: 'text',
    readOnly: true,
    value: invite.url,
    on: { focus: (e) => e.target.select() },
  });
  input.spellcheck = false;

  const copyBtn = h('button', { class: 'btn btn--primary', type: 'button' }, icon('copy'), t('invite.copy'));
  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(invite.url, input);
    if (ok) toast(t('invite.copied'));
    else {
      toast(t('invite.copyFailed'), { variant: 'error' });
      input.focus();
    }
  });

  const whatsapp = h('a', {
    class: 'btn btn--secondary',
    href: whatsappUrl({ name: client.name, phone: client.phone, url: invite.url, lang: client.lang }),
    target: '_blank',
    rel: 'noopener noreferrer',
    text: t('invite.whatsappSend'),
  });

  return {
    root: h(
      'div',
      { class: 'invite' },
      h('label', { class: 'field__label', htmlFor: inputId, text: t('invite.link') }),
      input,
      h('div', { class: 'invite__actions' }, copyBtn, whatsapp),
      h('p', { class: 'field__hint', text: t('invite.validity') }),
    ),
    copyBtn,
    input,
  };
}
