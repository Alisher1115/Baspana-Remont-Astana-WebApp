// Точка входа демо-версии (dist/demo/js/demo/boot.js): хранилище → обёртка fetch → приложение.
// Входа в демо нет: /api/auth/me всегда отвечает владельцем «Азина», а если приложение
// «выходит» (кнопка «Выйти»), перед следующим экраном владелец возвращается.
import { initStore } from './store.js';
import { installShim } from './shim.js';

const TEXT = {
  loading: { ru: 'Загрузка…', kk: 'Жүктелуде…' },
  slow: {
    ru: 'Не удаётся связаться с базой данных. Проверьте интернет — страница откроется сама, как только связь появится.',
    kk: 'Дерекқормен байланыс орнамай тұр. Интернетті тексеріңіз — байланыс орнаған кезде бет өзі ашылады.',
  },
  failed: {
    ru: 'Не удалось открыть базу данных этой страницы. Обновите страницу через минуту; если не поможет — откройте её заново из Claude.',
    kk: 'Бұл беттің дерекқоры ашылмады. Бір минуттан кейін бетті жаңартыңыз; көмектеспесе — оны Claude ішінен қайта ашыңыз.',
  },
  outside: {
    ru: 'Эта страница работает только внутри Claude. Откройте её по ссылке на артефакт в Claude.',
    kk: 'Бұл бет тек Claude ішінде жұмыс істейді. Оны Claude-тағы артефакт сілтемесі арқылы ашыңыз.',
  },
  broken: {
    ru: 'Связь с базой данных прервалась: новые изменения могут не сохраниться. Обновите страницу.',
    kk: 'Дерекқормен байланыс үзілді: жаңа өзгерістер сақталмауы мүмкін. Бетті жаңартыңыз.',
  },
  local: {
    ru: 'Демо-данные хранятся только в этом браузере (локальная проверка).',
    kk: 'Демо деректер тек осы браузерде сақталады (жергілікті тексеру).',
  },
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function el(tag, className, text, lang) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  if (lang) node.lang = lang;
  return node;
}

/** Сообщение на двух языках в #app (стили — существующие классы приложения).
 *  Над ним ещё нет ни полосы «Демо-версия», ни шапки: отступ от верхней панели приложения
 *  Claude на iPhone (safe-area-inset-top) даёт класс demo-boot. */
function showMessage(key, { error = false } = {}) {
  const app = document.getElementById('app');
  if (!app) return;
  const box = el('div', error ? 'state state--error' : 'state state--loading');
  box.setAttribute('role', error ? 'alert' : 'status');
  box.append(el('p', 'state__text', TEXT[key].ru, 'ru'), el('p', 'state__text', TEXT[key].kk, 'kk'));
  const page = el('div', 'page page--narrow demo-boot');
  page.append(box);
  app.replaceChildren(page);
}

/** Полоса предупреждения над приложением (не исчезает сама). */
function showBanner(key) {
  if (document.querySelector('.demo-alert')) return;
  const banner = el('div', 'notice notice--error demo-alert');
  banner.setAttribute('role', 'alert');
  banner.append(el('p', null, TEXT[key].ru, 'ru'), el('p', null, TEXT[key].kk, 'kk'));
  document.body.prepend(banner);
}

function hasClaude() {
  return typeof window.claude === 'object' && window.claude !== null && typeof window.claude.use === 'function';
}

/** Ждём window.claude недолго: локальный режим — только на своём компьютере. */
async function detectRuntime() {
  if (hasClaude()) return 'artifact';
  const host = location.hostname;
  if (location.protocol === 'file:' || LOCAL_HOSTS.has(host) || host.endsWith('.localhost')) return 'local';
  for (let i = 0; i < 20 && !hasClaude(); i += 1) await new Promise((r) => setTimeout(r, 100));
  return hasClaude() ? 'artifact' : 'none';
}

async function main() {
  document.documentElement.classList.add('is-demo');
  const loadingTimer = setTimeout(() => showMessage('loading'), 300);

  let store;
  try {
    const runtime = await detectRuntime();
    if (runtime === 'none') {
      clearTimeout(loadingTimer);
      console.error('[демо] нет window.claude: страница открыта вне артефакта');
      showMessage('outside', { error: true });
      return;
    }
    store = await initStore({
      claude: runtime === 'artifact' ? window.claude : null,
      onSlow: () => {
        clearTimeout(loadingTimer);
        showMessage('slow', { error: true });
      },
    });
  } catch (err) {
    clearTimeout(loadingTimer);
    console.error('[демо] хранилище недоступно:', err);
    showMessage('failed', { error: true });
    return;
  }
  clearTimeout(loadingTimer);

  // Право на загрузку фото: живая привязка в config.js (виды читают её при отрисовке, открытое окно
  // записи подписано на onCanUploadChange). null — ответ claude.use("assets") ещё не пришёл.
  const config = await import('../config.js');
  if (typeof config.setCanUploadPhotos === 'function') {
    config.setCanUploadPhotos(store.canUpload);
    store.onCanUploadChange((value) => config.setCanUploadPhotos(value));
  }
  store.onStatusChange((status) => {
    if (status === 'broken') showBanner('broken');
  });
  if (store.mode === 'local') console.info(`[демо] ${TEXT.local.ru}`);

  const { api } = installShim(store);

  // Без экрана входа: если пользователя «разлогинили», перед отрисовкой возвращаем владельца.
  // Хук регистрируется раньше хуков app.js, поэтому их проверка входа уже видит владельца.
  const [router, session] = await Promise.all([import('../router.js'), import('../session.js')]);
  router.beforeEach(() => {
    if (!session.getUser()) session.setUser(api.currentUser());
  });

  await import('../app.js');
}

main().catch((err) => {
  console.error('[демо] запуск не удался:', err);
  showMessage('failed', { error: true });
});
