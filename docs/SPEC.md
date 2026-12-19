# Кабинет Baspana Remont Astana — спецификация (v2)

Единый источник правды для бэкенда, интерфейса и тестов. Если код расходится со спецификацией — прав документ.

> **Для разработчиков.** Часть кода уже написана по прошлой версии этого документа (вход через Instagram, только русский язык, без фото, уведомлений и PDF). Доводите существующие файлы до v2, а не пишите их заново. Рабочая база данных уже есть (на сервере — пользователи, входы, сессии, ссылки для входа): уже выполненные миграции не меняйте, схему меняйте только новыми шагами миграции (§4) — идемпотентно, без потери строк и без выхода пользователей из кабинета.

## 1. Что это

Компания **Baspana Remont Astana** (ремонт в Астане). Владелец кабинета — **Азина**, роль `admin`; записи вносит и меняет **только она**. По каждому объекту (заказу) она записывает:

- **Доход** — клиент внёс деньги;
- **Расход** — оплачены материалы или работы; к расходу можно приложить **фото чеков**.

У каждой записи есть **дата, сумма и описание** (описание вводится вручную, без категорий и готовых вариантов).

Клиент (роль `client`) входит в кабинет и видит **только свои** объекты: над таблицами — три показателя `Внесено − Потрачено = Остаток`, ниже — **две отдельные таблицы «Доходы» и «Расходы»**.

Пример из ТЗ: клиент внёс 2 500 000 ₸, владелец записал расход 1 000 000 ₸ на сухие смеси → остаток 1 500 000 ₸.

Решения заказчика:
- **Вход через Google или по одноразовой ссылке; Apple и Instagram убраны по решению заказчика.** Без логинов и паролей. Владелец входит только через Google. Клиент — через Google (аккаунт, например почта Gmail) или без него, по ссылке для входа, которую Азина присылает в WhatsApp (§5.3; вход по ссылке одобрен владельцем). От Apple и Instagram не должно остаться ни кнопок, ни кода, ни настроек.
- Клиента добавляет Азина: по почте и/или ссылкой для входа, которую можно отправить в WhatsApp.
- Суммы — **только целые тенге**, без тиынов.
- **Два языка: русский и казахский** — весь интерфейс, письма и PDF.
- **Уведомления клиенту** о новых и изменённых записях — письмом на почту (сводкой) и отметками «Новое» в кабинете.
- **Выгрузка в PDF** — отчёт по объекту, по желанию с фото чеков.
- Только кабинет, без публичного сайта компании.

Оформление — в стиле логотипа (§13): главный цвет — бордовый, дополнительный — золотой (пыльно-красный и жёлтый из ТЗ сведены к цветам логотипа), фон — белый, текст — чёрный. Обязательна мобильная версия: Азина вносит расход с телефона прямо на объекте.

## 2. Стек и структура

- Node.js ≥ 22.13 (разработка на 24). **Ноль npm-зависимостей**: `node:http`, `node:https`, `node:tls`, `node:net`, `node:sqlite` (`DatabaseSync`), `node:crypto`, `node:zlib`, глобальный `fetch`, `node:test`.
- ES-модули (`"type": "module"`).
- Фронтенд — статический HTML + CSS + JS-модули без сборки, роутинг через History API.

```
package.json            scripts: start, dev, test, seed:demo, admin, mail:test
server/
  index.js              запуск: читает .env и env (§2.1), вызывает createApp, слушает PORT
  app.js                export function createApp(options) — §11
  db.js                 открытие БД, PRAGMA, миграции по user_version
  auth/…                сессии, вход через Google (OAuth), ссылки для входа, dev-вход
  routes/…              обработчики API
  attachments.js        хранение фото чеков (§7)
  notify/…              очередь событий и рассылка сводок (§8)
  mail/…                SMTP-клиент, шаблоны писем, папка outbox (§8)
  pdf/…                 PDF-writer (TrueType + JPEG) и вёрстка отчёта (§9)
  i18n/{ru,kk}.js       серверные строки: письма, PDF, страница отписки, политика конфиденциальности (§10)
  privacy.js            страница /privacy — политика конфиденциальности (§5.7)
  assets/logo-pdf.jpg   логотип для шапки PDF — УЖЕ ГОТОВ (707×158, белый фон)
  static.js, http.js, validate.js, …
scripts/
  create-admin.js       npm run admin -- --email azina@gmail.com --name "Азина"
  seed-demo.js          npm run seed:demo (§12)
  test-mail.js          npm run mail:test -- --to адрес@example.com [--lang kk] — одно тестовое письмо через почту из .env (§8.2)
public/
  index.html, manifest.webmanifest
  img/                  логотипы и иконки — УЖЕ ГОТОВЫ, не менять (§13)
  css/styles.css
  js/…, js/i18n/{index,ru,kk}.js
tests/                  node:test против createApp
data/                   app.db, uploads/, outbox/ (всё в .gitignore)
.env.example            все переменные с комментариями (без секретов)
README.md               на русском: что это, локальный запуск, настройка Google и почты, как давать доступ клиентам
docs/DEPLOY.md          на русском: пошагово на VPS PS.kz / Hoster.kz с бесплатным сертификатом
```

Скрипты `package.json`:

```json
"start": "node --disable-warning=ExperimentalWarning server/index.js",
"dev": "node --disable-warning=ExperimentalWarning --watch server/index.js",
"test": "node --disable-warning=ExperimentalWarning --test tests/",
"seed:demo": "node --disable-warning=ExperimentalWarning scripts/seed-demo.js",
"admin": "node --disable-warning=ExperimentalWarning scripts/create-admin.js",
"mail:test": "node --disable-warning=ExperimentalWarning scripts/test-mail.js"
```

`server/index.js` загружает `.env` из корня, если файл есть (уже заданные переменные окружения не перезаписываются).

### 2.1. Переменные окружения

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `PORT` | `3000` | порт |
| `HOST` | `0.0.0.0` | интерфейс |
| `PUBLIC_URL` | `http://localhost:PORT` | внешний адрес без `/` в конце: redirect URI, ссылки для входа, ссылки в письмах. `https://…` → cookie получают `Secure`. Проверяется при запуске: `http(s)://` + домен (и порт), без пути, `?`, `#` и логина — иначе сервер не запускается и пишет в журнал пример `https://cabinet.example.kz`. Google настроен, а адрес не `https://` и не `http://localhost…` — предупреждение в журнале (Google принимает http только для localhost) |
| `DB_PATH` | `./data/app.db` | файл SQLite (папка создаётся) |
| `UPLOAD_DIR` | `<папка DB_PATH>/uploads` | фото чеков |
| `TRUST_PROXY` | `0` | `1` — IP клиента из `X-Forwarded-For` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | — | включают вход через Google |
| `SMTP_HOST` | — | почтовый сервер (Gmail — `smtp.gmail.com`). Без него письма складываются файлами `.eml` в `OUTBOX_DIR` |
| `SMTP_SECURE` | по порту: `465` → `1`, иначе `0` | `1` — TLS сразу, `0` — STARTTLS. TLS обязателен для любого сервера, кроме локального (§8.2) |
| `SMTP_PORT` | `465`; при `SMTP_SECURE=0` — `587` | порт SMTP |
| `SMTP_USER`, `SMTP_PASS` | — | вход (`AUTH`). Gmail: полный адрес ящика и пароль приложения из 16 букв (пробелы, с которыми Google его показывает, убираются) |
| `MAIL_FROM` | `Baspana Remont Astana <SMTP_USER>`, если `SMTP_USER` — адрес почты, иначе `Baspana Remont Astana <noreply@хост PUBLIC_URL>` | отправитель: `From` и конверт `MAIL FROM`. Адрес без имени получает имя `Baspana Remont Astana`. Для Gmail — тот же адрес, что `SMTP_USER` |
| `MAIL_REPLY_TO` | — | необязательный `Reply-To`: куда приходят ответы клиентов. Неверный `MAIL_FROM`/`MAIL_REPLY_TO` — ошибка настройки, рассылка на паузе (§8.2) |
| `OUTBOX_DIR` | `<папка DB_PATH>/outbox` | куда класть письма, если SMTP не настроен. Файлы писем старше 14 дней кабинет удаляет сам (§8.2) |
| `NOTIFY_DELAY_MINUTES` | `10` | тишина после последнего изменения, после которой уходит сводка |
| `NOTIFY_MAX_DELAY_MINUTES` | `60` | максимальная задержка сводки |
| `PDF_FONT_REGULAR`, `PDF_FONT_BOLD` | автопоиск (§9) | пути к .ttf с кириллицей и казахскими буквами |
| `ADMIN_EMAIL`, `ADMIN_NAME` | — | если admin ещё нет — создать при старте |
| `PRIVACY_OPERATOR` | `Baspana Remont Astana` | оператор персональных данных на странице `/privacy` (§5.7): название ИП или ТОО, как в документах компании |
| `PRIVACY_CONTACT_EMAIL` | — | почта для вопросов о персональных данных на `/privacy` — рабочая почта компании, а не адрес, которым входят в кабинет. Не задана — строки с почтой на странице нет (почта из БД не подставляется) |
| `DEV_LOGIN` | `0` | `1` — локальный вход без Google (§5.6). Никогда в продакшене |

Вход через Google «включён», только если заданы обе его переменные. В `.env` одно значение — одна строка (кавычки `'…'` и `"…"` допустимы).

Ошибка настроек при запуске (неверный `PUBLIC_URL`, `ADMIN_EMAIL`/`ADMIN_NAME`, недоступная папка `DB_PATH`/`UPLOAD_DIR`/`OUTBOX_DIR`) — одна понятная строка «Не удалось запустить кабинет: …» в журнал и выход с кодом 1, без трассировки стека.

## 3. Деньги и даты

- **Все суммы в API, БД, письмах и PDF — целые тенге.** Поля: `amount`, `income`, `expense`, `balance`.
- Сумма записи: `Number.isSafeInteger(amount)`, `1 ≤ amount ≤ 100_000_000_000`. Дробное, строка, 0, отрицательное → 400 `code:"amount_invalid"`, `field:"amount"`.
- `balance = income − expense`, может быть отрицательным (перерасход).
- Дата записи `date` — `YYYY-MM-DD`, реальная календарная дата, год 2000–2100, без часовых поясов.
- Метки времени (`createdAt`, `updatedAt`, `seenAt`, `lastLoginAt`, `expiresAt`) — ISO-строки UTC.

Интерфейс:
- Ввод суммы: `inputmode="numeric"`, принимает `2500000` и `2 500 000`; пробелы (обычные, U+00A0, U+202F) удаляются, затем `/^\d{1,12}$/`, > 0, ≤ 100 000 000 000. Запятая/точка → ошибка под полем. Во время ввода поле расставляет пробелы между разрядами, курсор не прыгает.
- Вывод: группировка разрядов пробелами (неразрывный пробел U+00A0), затем U+00A0 и `₸`: `2 500 000 ₸`. Отрицательные — с минусом U+2212: `−300 000 ₸`. Одинаково для обоих языков.
- Дата: `18.12.2026` в обоих языках. Дата по умолчанию — сегодняшняя **локальная** дата устройства.

## 4. Модель данных (SQLite)

```sql
PRAGMA foreign_keys = ON;  -- на каждом соединении
PRAGMA journal_mode = WAL;

CREATE TABLE users (
  id                INTEGER PRIMARY KEY,
  role              TEXT NOT NULL CHECK (role IN ('admin','client')),
  name              TEXT NOT NULL,
  email             TEXT COLLATE NOCASE,                 -- для автопривязки и писем; NULL если нет
  phone             TEXT NOT NULL DEFAULT '',
  lang              TEXT NOT NULL DEFAULT 'ru' CHECK (lang IN ('ru','kk')),
  notify            INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0,1)),   -- письма о записях
  notify_token_hash TEXT,                                -- sha256 токена ссылки отписки
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  last_login_at     TEXT,                                -- миграция 2: последний вход по ссылке или через Google
  last_login_method TEXT CHECK (last_login_method IN ('link','google'))   -- как вошёл; dev-вход не записывается
);
CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;

CREATE TABLE identities (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider      TEXT NOT NULL CHECK (provider IN ('google')),
  subject       TEXT NOT NULL,             -- sub у Google
  email         TEXT,                      -- почта, которую прислал Google
  created_at    TEXT NOT NULL,
  last_login_at TEXT,
  UNIQUE (provider, subject)
);

CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,                -- создание + 7 дней (ссылка для входа, §5.3)
  used_at    TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE oauth_flows (
  state_hash    TEXT PRIMARY KEY,
  provider      TEXT NOT NULL,
  code_verifier TEXT,
  nonce         TEXT,
  next_path     TEXT NOT NULL DEFAULT '/',
  invite_hash   TEXT,
  expires_at    TEXT NOT NULL,             -- создание + 10 минут
  created_at    TEXT NOT NULL
);

CREATE TABLE objects (
  id         INTEGER PRIMARY KEY,
  title      TEXT NOT NULL,
  address    TEXT NOT NULL DEFAULT '',
  client_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX objects_client ON objects(client_id);

CREATE TABLE entries (
  id          INTEGER PRIMARY KEY,
  object_id   INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('income','expense')),
  amount      INTEGER NOT NULL CHECK (amount > 0),   -- целые тенге
  entry_date  TEXT NOT NULL,
  description TEXT NOT NULL,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX entries_object ON entries(object_id, entry_date);

-- фото чеков (§7)
CREATE TABLE attachments (
  id         INTEGER PRIMARY KEY,
  entry_id   INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  file_name  TEXT NOT NULL UNIQUE,         -- случайное имя на диске, напр. 3f9a…c1.jpg
  size       INTEGER NOT NULL,
  width      INTEGER NOT NULL,
  height     INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX attachments_entry ON attachments(entry_id);

-- когда пользователь последний раз открывал объект (отметки «Новое»)
CREATE TABLE object_views (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_id INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  seen_at   TEXT NOT NULL,
  PRIMARY KEY (user_id, object_id)
);

-- очередь уведомлений клиенту (§8)
CREATE TABLE notification_events (
  id         INTEGER PRIMARY KEY,
  client_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_id  INTEGER REFERENCES objects(id) ON DELETE CASCADE,
  entry_id   INTEGER,                      -- без FK: запись может быть уже удалена
  type       TEXT NOT NULL CHECK (type IN ('entry_created','entry_updated','entry_deleted','photo_added')),
  payload    TEXT NOT NULL,                -- JSON-снимок: {entry:{kind,amount,date,description}, before?:{…}, photos?:n}
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','skipped','failed')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  sent_at    TEXT
);
CREATE INDEX notification_pending ON notification_events(status, client_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,                -- клиент: последнее продление + 180 дней; владелец: вход + 30 дней (§5.4)
  created_at TEXT NOT NULL
);
```

Миграции — через `PRAGMA user_version` (идемпотентно при перезапуске). Только подготовленные выражения. Многошаговые изменения — в транзакции. Рабочая база уже есть, поэтому новые изменения схемы — только новыми шагами в конце `MIGRATIONS` (`server/db.js`), выполненные шаги не меняются. Шаг 2 (вход по ссылке): `ALTER TABLE users ADD COLUMN last_login_at`, `last_login_method`; время последнего входа Google переносится из `identities.last_login_at` (способ `google`). Строки, сессии и ссылки не трогаются: все вошедшие остаются в кабинете, отправленные ссылки действуют до своего срока.

## 5. Вход и безопасность

### 5.1. Общая схема входа

Клиент может войти и без Google — по ссылке для входа (§5.3). Ниже — вход через Google.

1. `/login` (или `/invite/:token`) запрашивает `GET /api/auth/providers` и показывает кнопку «Войти через Google», если Google настроен.
2. Кнопка — обычная ссылка на `GET /auth/google/start?next=<путь>&invite=<токен>` (оба параметра необязательны). Других провайдеров нет: любой другой `:provider` обрабатывается как неизвестный (п. 3). `/auth/*` — только `GET`: `HEAD` (его шлют предзагрузчики и прокси) и прочие методы → 404 `not_found` без последствий — без строки в `oauth_flows`, обмена `code` и сессии, одноразовый `state` не расходуется.
3. `start`: неизвестный провайдер или Google не настроен → `/login?error=failed`. Генерирует `state` (32 байта base64url), `nonce` и PKCE `code_verifier` (32 байта, S256). Строка в `oauth_flows` (хэш state, provider, verifier, nonce, безопасный `next`, хэш invite). Cookie `oflow=<state>`: `HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600`, `Secure` при `https`. `SameSite=Lax` достаточно: Google возвращает пользователя обычным переходом верхнего уровня (GET-редирект), а в нём Lax-cookie отправляется. Затем `302` на Google.
4. Callback — только `GET /auth/google/callback` (параметры в query). `HEAD`, `POST` и callback любого другого провайдера → 404 `not_found`.
   - `error` от Google → `/login?error=cancelled`;
   - `state` из запроса совпадает с cookie `oflow` (`timingSafeEqual`), найден в `oauth_flows` для `google`, не просрочен; строка сразу удаляется, cookie очищается. Иначе → `/login?error=expired`;
   - обмен `code` на токены с `code_verifier` из flow (`fetch`, таймаут 10 с), проверки §5.2. Сбой → `/login?error=failed&provider=google`; в лог — причина без токенов.
5. Пользователь по личности `{provider: 'google', subject, email, emailVerified, name}`:
   1. есть `identities(provider, subject)` → он; если вход начат со страницы ссылки (invite во flow) и ссылка действует и принадлежит этому же пользователю — она гасится (иначе до конца срока ею можно было бы войти кнопкой «Войти в кабинет»); ссылку другого пользователя чужой аккаунт Google не гасит;
   2. иначе invite из flow (ссылка для входа, §5.3) существует, не использован, не просрочен → привязать к его пользователю, invite пометить использованным (условным `UPDATE … WHERE used_at IS NULL`: если ссылкой тем временем вошли кнопкой «Войти в кабинет», привязки нет). Невалидный invite → `/login?error=invite_invalid`;
   3. иначе `emailVerified` и почта совпадает (без учёта регистра) с `users.email` → привязать; прежние неиспользованные ссылки для входа этого пользователя гасятся (удаляются) — уже отправленная ссылка не остаётся ключом для привязки ещё одного аккаунта; если второй аккаунт нужен, Азина выдаёт новую ссылку;
   4. иначе → `/login?error=no_access`, без сессии.
   Привязка и создание сессии — одна транзакция. У identity обновляются `email`, `last_login_at`.
6. Сессия (§5.4; у пользователя запоминаются время входа и способ `google`), cookie `sid`, `302` на `next` (по умолчанию `/`).

`next` безопасен, только если начинается с `/`, не с `//` и не с `/\`, без управляющих символов; иначе `/`.

### 5.2. Google

Подпись id_token **не проверяем**: токен получен напрямую с token endpoint по TLS (OpenID Connect Core 3.1.3.7 п. 6). Обязательно проверяем `iss`, `aud` = client_id, `exp` > сейчас (допуск 60 с), `nonce`, наличие `sub`.

**Google**: authorize `https://accounts.google.com/o/oauth2/v2/auth` (`client_id, redirect_uri=PUBLIC_URL/auth/google/callback, response_type=code, scope="openid email profile", state, nonce, code_challenge, code_challenge_method=S256, prompt=select_account`); token `https://oauth2.googleapis.com/token` (form: `code, client_id, client_secret, redirect_uri, grant_type=authorization_code, code_verifier`). `iss` ∈ {`https://accounts.google.com`, `accounts.google.com`}; `email`, `email_verified` (подтверждением считается только булево `true`), `name` (только подсказка: не перезаписывает имя, заданное Азиной).

Адреса authorize/token переопределяются через `createApp({providers})` (§11).

### 5.3. Ссылка для входа

Бывшее «приглашение»: одна ссылка и для первого входа, и для входа без Google. Ссылка `PUBLIC_URL/invite/<token>` (путь и таблица `invites` прежние — уже отправленные ссылки действуют до своего срока). Токен — 32 случайных байта base64url, в БД sha256. Срок 7 дней (`INVITE_TTL_MS`, `server/auth/invites.js`), одноразовая; новая ссылка удаляет прежние неиспользованные этого пользователя.

- `GET /api/invites/:token` (без входа) → `{valid:true, name, linkLogin, senderEmail?}` или 404 `{valid:false, code:"invite_invalid"}`. `linkLogin` — можно ли войти по ссылке без Google: `true` только у клиента (`role = 'client'`). `senderEmail` — как в `User`, §6 «Вход и профиль»; только если ссылка клиента с включёнными письмами (`notify = 1`): владельцу и клиенту без писем их не обещаем.
- **Превью ссылку не гасят.** WhatsApp и другие приложения открывают ссылки ради превью. `GET`/`HEAD /invite/<token>` (страница интерфейса), `GET`/`HEAD /api/invites/:token` и не-POST запросы к `/api/invites/:token/login` ничего не меняют: ни `used_at`, ни сессий.
- **Вход по ссылке** — только явный `POST /api/invites/:token/login` (кнопка «Войти в кабинет»), с CSRF-правилом §5.4 (`X-Requested-With: fetch`, `Origin` своего хоста) и под лимитом `/api/invites/*`. Одна транзакция: ссылка действительна → её пользователь — клиент → ссылка гасится условным `UPDATE … WHERE used_at IS NULL AND expires_at > now` → прежняя сессия этого браузера удаляется → новая сессия клиента (§5.4), у пользователя запоминаются время входа и способ `link`. Ответ 200 `{user}` + `Set-Cookie: sid`. Из двух одновременных запросов входит ровно один, второй получает 404 `invite_invalid`. Неизвестная, использованная, просроченная ссылка → 404 `{valid:false, code:"invite_invalid"}`, без сессии. Ссылка владельца (`role = 'admin'`) → 403 `forbidden`, ссылка не гасится: владелец входит только через Google (§5.1, `?invite=`).
- После входа интерфейс заменяет `/invite/<token>` в истории на `/` (`history.replaceState`): токен не остаётся ни в адресной строке, ни в истории. Сервер не пишет токен в журнал: в строке ошибки путь — `/invite/…`, `/api/invites/…/login`.
- Через Google ссылка работает как раньше (§5.1 п. 5.2): привязывает Google к своему пользователю — дальше клиент входит с любого устройства без новой ссылки. Если этот Google уже привязан к тому же пользователю, вход через Google со страницы ссылки тоже гасит ссылку (§5.1 п. 5.1): ссылка срабатывает один раз, каким бы способом по ней ни вошли.

### 5.4. Сессии, CSRF, заголовки

- **Сессия**: 32 случайных байта base64url в cookie `sid`, в БД sha256. `HttpOnly; SameSite=Lax; Path=/`, `Secure` при `https`. Просроченные сессии, flows и ссылки для входа периодически чистятся.
  - **Клиент** (вход по ссылке и через Google): `Max-Age=15552000` (180 дней), срок скользящий. Запрос к `/api/*`, требующий входа, продлевает сессию до «сейчас + 180 дней» и отвечает новым `Set-Cookie: sid` (тот же токен, тот же `Max-Age`) — не чаще раза в сутки, иначе без записи в БД и без `Set-Cookie`. 180 дней без посещений — сессия истекает.
  - **Владелец**: `Max-Age=2592000` (30 дней от входа), без продления; не дольше 30 дней от входа и сессия, созданная, когда пользователь ещё был клиентом.
  - Сессии, созданные до миграции 2 (30 дней), продолжают действовать; у клиента первое же посещение продлевает сессию до 180 дней.
- **CSRF**: каждый не-GET/HEAD запрос к `/api/*` — с заголовком `X-Requested-With: fetch`, иначе 403 `code:"csrf"`. Есть `Origin` — его host совпадает с `Host`, иначе 403. `GET /auth/google/callback` защищён `state` + `oflow`, `nonce` и PKCE; `POST /notify/off` — токеном отписки.
- **Тело**: JSON для `/api` (≤ 64 КБ → 413 `too_large`; плохой JSON → 400 `bad_json`); загрузка фото — сырые байты JPEG (§7); `POST /notify/off` — urlencoded ≤ 16 КБ.
- **Частота**: `/auth/*`, `/notify/*` и `/api/invites/*` (в том числе `POST /api/invites/:token/login`) — ≤ 60 запросов за 15 минут с IP, иначе 429 (`/auth/*` → редирект `/login?error=too_many`). В памяти экземпляра.
- **Права**: без сессии любой `/api/*`, кроме `GET /api/auth/providers`, `GET /api/invites/:token`, `POST /api/invites/:token/login` и dev-входа, → 401 `unauthorized`. Клиент на admin-эндпоинтах → 403 `forbidden`. Клиент на чужой объект, запись, фото или PDF → **404**.
- **Заголовки на всех ответах** (JSON, ошибки, редиректы, статика, фото, PDF, HTML-страницы отписки и политики конфиденциальности):
  - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`
  - API-, `/auth/*`- и `/notify/*`-ответы: `Cache-Control: no-store` (кроме фото — §7).
- **Статика**: из `public/` с защитой от выхода за папку (`..`, `%2e%2e`, обратные слэши, NUL → 404). MIME минимум для `.html .css .js .mjs .json .png .webp .jpg .svg .ico .woff2 .txt .webmanifest` (текстовые — `; charset=utf-8`). `Cache-Control: no-cache`. GET/HEAD на путь без расширения, не начинающийся с `/api/`, `/auth/`, `/notify/` и кроме `/privacy` (§5.7), → `public/index.html`. Неизвестный файл с расширением → 404.
- **XSS**: в интерфейсе пользовательские данные — только через `textContent`/создание элементов; `innerHTML` — лишь для статической разметки без данных. В письмах, на странице отписки и на странице политики конфиденциальности все данные экранируются. CSP: никаких inline `<script>`, `<style>`, `style="…"`, `on*=`; стили из JS — `el.style.prop = …` или классы. Inline `<svg>` допустим.

### 5.5. Владелец

`npm run admin -- --email azina@gmail.com --name "Азина"` создаёт admin (или обновляет того, у кого эта почта) и печатает ссылку для входа `PUBLIC_URL/invite/<token>` (7 дней; владелец входит по ней только через Google — на случай, если аккаунт Google владельца — на другой почте). `ADMIN_EMAIL`/`ADMIN_NAME` в env — то же при старте, если admin ещё нет.

### 5.6. Локальный вход для разработки

Только если `DEV_LOGIN=1` **и** `Host` — `localhost`, `127.0.0.1` или `[::1]` (любой порт) **и** `NODE_ENV !== 'production'`; иначе 404. При старте с `DEV_LOGIN=1` — заметное предупреждение в логе.
- `GET /api/auth/dev-users` → `{users:[{id, name, role}]}`;
- `POST /api/auth/dev-login` `{userId}` → `{user}` + cookie `sid`.

### 5.7. Политика конфиденциальности (`/privacy`)

Публичная страница для клиентов и для Google: без адреса политики на авторизованном домене Google не переводит OAuth-приложение в «In production» (App home page = `PUBLIC_URL`, Privacy policy = `PUBLIC_URL/privacy`). Закон РК № 94-V требует сообщать субъекту цели, состав данных, место хранения (ст. 12 п. 2), сроки, права (ст. 24) и контакт оператора.

- `GET /privacy` (и `/privacy/`) — **без входа**, 200, полный HTML-документ с сервера (`server/privacy.js`), без JS: текст виден и без выполнения скриптов. Не SPA: перед `static.js` (`/privacy/…`, `/privacyx` и т. п. — как раньше, `index.html`). `HEAD` — те же заголовки без тела; другие методы → 405, `Allow: GET, HEAD`. `Cache-Control: no-cache`, `Content-Language`, все заголовки безопасности §5.4. Cookie не ставит.
- Язык: `?lang=kk` — казахский, любое другое значение или без параметра — русский. `<html lang>` по языку. Вверху — шапка кабинета (домик + надпись, золотая полоса) и переключатель «Рус / Қаз» обычными ссылками (`/privacy`, `/privacy?lang=kk`, у текущего — `aria-current="page"`). Стили — `/css/styles.css` (блок `.policy`), под CSP: без inline `<script>`, `<style>`, `style=`, `on*=`.
- Тексты — `server/i18n` (`privacy.*`), одинаковые ключи ru/kk. Дата редакции — константа `PRIVACY_EFFECTIVE_DATE` (`19.12.2026`), меняется вместе с текстом.
- Подстановки (все экранируются): оператор — `PRIVACY_OPERATOR` (по умолчанию «Baspana Remont Astana»); почта — только `PRIVACY_CONTACT_EMAIL` (почта admin из БД не подставляется: это адрес входа через Google); не задана — строки с почтой нет, а в «Ваших правах» — «свяжитесь с нами так же, как по ремонту»; ссылка `mailto:` — только если значение похоже на адрес почты. Адрес сайта — хост из `PUBLIC_URL`.
- Содержание — только то, что кабинет хранит на самом деле (§4): оператор и контакт; чьи данные (клиенты и владелец); какие (имя, телефон, почта; аккаунт Google — идентификатор, почта, время входа; когда и как — по ссылке или через Google — последний раз входили; объекты — название, адрес, статус; записи — дата, сумма, описание, фото чеков; язык, согласие на письма, время просмотра объекта; cookie входа и журналы сервера с IP); цели; основание — согласие; где хранятся (сервер в Астане, Hoster.kz, ночные копии на том же сервере); вход по ссылке (ссылку присылает владелец, например в WhatsApp; 7 дней, срабатывает один раз; хранится только отпечаток; после входа cookie помнит устройство); вход через Google (из данных Google кабинет использует только имя, почту и идентификатор) и шрифты Google Fonts; cookie (cookie входа клиента — до 180 дней, продлевается при каждом посещении; владельца — до 30 дней); кому передаются (полный список: хостинг; Google — вход и шрифты; WhatsApp, если ссылку для входа прислали через него; почтовый сервис, если письма включены; Google и WhatsApp — за рубежом, трансграничная передача по ст. 16, то же для почтового сервиса за рубежом; не продаются, не для рекламы); сроки (пока идёт ремонт и после завершения, сами не удаляются — владелец удаляет по просьбе клиента; удалённое — из резервных копий и служебных записей о письмах примерно через 14 дней; события писем и файлы писем в `OUTBOX_DIR` — 14 дней, §8.2; журналы ~14 дней; cookie входа клиента — 180 дней с последнего посещения, владельца — 30 дней с входа; ссылка для входа — 7 дней или до первого входа по ней); права по ст. 24 и как ими воспользоваться; отключение писем ссылкой из письма или в настройках; изменения политики.
- Ссылки на страницу: на `/login` и `/invite/:token` под кнопками входа — «Входя, вы соглашаетесь с обработкой персональных данных по политике конфиденциальности.» (ссылка — «политике конфиденциальности», `/privacy` или `/privacy?lang=kk` по языку интерфейса); в `/settings` — «Политика конфиденциальности» внизу. Роутер интерфейса не перехватывает `/privacy` — обычный переход. В демо-сборке страницы нет — ссылок нет.

## 6. API

Все ответы — JSON (кроме 204, редиректов, фото, PDF, HTML отписки и страницы `/privacy` §5.7).

**Ошибки**: `{ "code": "<код>", "error": "Текст на русском (запасной)", "field"?: "<поле>" }`. Интерфейс показывает перевод по `code` (`errors.<code>` в словаре), а `error` — только если перевода нет.

| code | HTTP | когда |
|---|---|---|
| `unauthorized` | 401 | нет сессии |
| `forbidden` | 403 | не хватает прав |
| `csrf` | 403 | нет `X-Requested-With` / чужой `Origin` |
| `not_found` | 404 | нет такого ресурса/пути, нечисловой id, чужой объект |
| `bad_json` | 400 | некорректный JSON |
| `too_large` | 413 | тело больше лимита |
| `too_many` | 429 | частота |
| `title_invalid`, `address_invalid`, `client_invalid`, `status_invalid`, `kind_invalid`, `amount_invalid`, `date_invalid`, `description_invalid`, `name_invalid`, `email_invalid`, `phone_invalid`, `lang_invalid`, `notify_invalid` | 400 | валидация, `field` = имя поля |
| `email_taken` | 409 | почта уже у другого пользователя, `field:"email"` |
| `photo_invalid` | 400 | не JPEG / пусто / не читаются размеры |
| `photo_too_large` | 413 | фото больше 8 МБ |
| `photo_limit` | 400 | больше 10 фото у записи |
| `invite_invalid` | 404 | ссылка для входа неизвестна, использована или просрочена |
| `pdf_font_missing` | 503 | не найден шрифт для PDF |
| `internal` | 500 | прочее (без стека в ответе) |

### Объекты JSON

```ts
User          = { id, name, email: string|null, role: 'admin'|'client', lang: 'ru'|'kk', notify: boolean }
ObjectSummary = {
  id, title, address, status: 'active'|'done',
  client: { id, name } | null,
  totals: { income, expense, balance },       // целые тенге
  entriesCount, lastEntryDate: 'YYYY-MM-DD' | null,
  unseenCount,                                // для клиента: записей, созданных/изменённых после его последнего просмотра (не смотрел ни разу → все); для admin всегда 0
  createdAt, updatedAt
}
Attachment = { id, entryId, size, width, height, url: '/api/attachments/<id>', createdAt }
Entry      = { id, objectId, kind: 'income'|'expense', amount, date: 'YYYY-MM-DD', description,
               attachments: Attachment[], createdAt, updatedAt }
Identity   = { id, provider: 'google', label /* почта */, lastLoginAt: string|null }
Client     = { id, name, email: string|null, phone, lang, notify: boolean,
               notifyEmail: string|null /* куда реально уйдут письма: email или почта последнего входа */,
               objectsCount, identities: Identity[], invite: { expiresAt } | null /* действующая ссылка для входа */,
               lastLogin: { at, method: 'link'|'google' } | null /* последний вход; null — ещё не входил(а) */,
               activeSessions /* число непросроченных сессий */, createdAt }
Invite     = { url, expiresAt }   // ссылка для входа, §5.3
```

### Вход и профиль

| Метод и путь | Кто | Ответ |
|---|---|---|
| `GET /api/auth/providers` | все | `{providers:[{id:'google',name:'Google'}] /* [] — Google не настроен */, devLogin}` |
| `GET /api/auth/me` | вошедший | `{user}` |
| `PATCH /api/auth/me` | вошедший | `{lang?, notify?}` → `{user}`. `notify` меняет только клиент (у admin игнорируется) |
| `POST /api/auth/logout` | вошедший | 204, сессия удалена, `sid` очищен |
| `GET /auth/google/start`, `GET /auth/google/callback` | все | редиректы, §5.1 |
| `GET /api/invites/:token` | все | §5.3: `{valid, name, linkLogin, senderEmail?}`; ссылку не гасит |
| `POST /api/invites/:token/login` | все (CSRF §5.4) | §5.3: вход по ссылке → `{user}` + cookie `sid`; ссылка гасится |
| `GET /api/auth/dev-users`, `POST /api/auth/dev-login` | localhost + `DEV_LOGIN=1` | §5.6 |

Коды `?error=` на `/login`: `cancelled`, `expired`, `failed` (+`provider`), `no_access`, `invite_invalid`, `too_many`.

`user` в ответах `GET`/`PATCH /api/auth/me`, входа по ссылке и dev-входа: у клиента ещё `notifyEmail` (куда уйдут письма, как в `Client`) и `hasGoogle` (привязан ли Google: без него после выхода войти можно только по новой ссылке — интерфейс спрашивает подтверждение выхода, §13); у обоих — `senderEmail`, адрес, с которого приходят письма: из `From` писем (`MAIL_FROM`, по умолчанию `SMTP_USER`), только сам адрес — без имени, хоста, логина и пароля SMTP. Поле есть, только когда письма уходят через SMTP (задан `SMTP_HOST`); без SMTP (письма в `OUTBOX_DIR`), при неверном `MAIL_FROM` и в демо его нет. Нужно для подсказки «добавьте адрес в контакты» (новый ящик Gmail получатели поначалу отправляют в «Спам»): клиенту — в «Настройках», владельцу — в тексте ссылки для входа для WhatsApp (§13).

### Объекты

| Метод и путь | Кто | Тело | Ответ |
|---|---|---|---|
| `GET /api/objects` | admin — все; client — свои | — | `{objects}`: сначала `active`, затем `done`; внутри по `COALESCE(lastEntryDate, date(createdAt))` убыв., затем `id` убыв. |
| `POST /api/objects` | admin | `{title, address?, clientId?, status?}` | 201 `{object}` |
| `GET /api/objects/:id` | admin; client — свой | — | `{object, entries, seenAt}`; записи по `date` убыв., затем `id` убыв.; `seenAt` — **предыдущее** время просмотра этим пользователем (или `null`), после ответа сервер записывает текущее время в `object_views` |
| `PATCH /api/objects/:id` | admin | частично | `{object}` |
| `DELETE /api/objects/:id` | admin | — | 204; записи, фото (и файлы на диске), события — удаляются |
| `GET /api/objects/:id/report.pdf?lang=ru\|kk&photos=0\|1` | admin; client — свой | — | `application/pdf`, §9 |

Валидация: `title` 1–120 после trim; `address` 0–200; `clientId` — `null` или id пользователя с ролью `client`; `status` ∈ `active|done`.

### Записи и фото

| Метод и путь | Кто | Тело | Ответ |
|---|---|---|---|
| `POST /api/objects/:id/entries` | admin | `{kind, amount, date, description}` | 201 `{entry, totals}` |
| `PATCH /api/entries/:id` | admin | частично | `{entry, totals}` |
| `DELETE /api/entries/:id` | admin | — | `{totals}`; фото и их файлы удаляются |
| `POST /api/entries/:id/attachments` | admin | сырые байты JPEG, `Content-Type: image/jpeg` | 201 `{attachment}` |
| `GET /api/attachments/:id` | admin; client — своего объекта | — | байты JPEG (§7) |
| `DELETE /api/attachments/:id` | admin | — | 204, файл удалён |

Валидация записи: `kind` ∈ `income|expense`; `amount` — §3; `date` — §3; `description` 1–300 после trim.

### Клиенты

| Метод и путь | Кто | Тело | Ответ |
|---|---|---|---|
| `GET /api/clients` | admin | — | `{clients}` по имени |
| `POST /api/clients` | admin | `{name, email?, phone?, lang?, notify?}` | 201 `{client, invite}` |
| `PATCH /api/clients/:id` | admin | частично | `{client}` |
| `DELETE /api/clients/:id` | admin | — | 204; объекты остаются с `client = null`; личности, ссылки для входа, сессии, просмотры, события удаляются |
| `POST /api/clients/:id/invite` | admin | — | 201 `{invite}` — новая ссылка для входа (§5.3), прежние неиспользованные удаляются |
| `DELETE /api/clients/:id/sessions` | admin | — | 204; все сессии клиента удаляются («Выйти на всех устройствах»); входы Google, ссылки и `lastLogin` остаются |
| `DELETE /api/clients/:id/identities/:identityId` | admin | — | 204; удаляются все сессии клиента (и после входа по ссылке: способ входа у сессии не хранится). Если `users.email` совпадает (без учёта регистра) с почтой этого входа, почта в карточке очищается (`null`) в той же транзакции — иначе тот же аккаунт Google сразу привязался бы снова по почте (§5.1 п. 5.3) |

Только роль `client` (admin через эти пути — 404). Валидация: `name` 1–100; `email` — пусто/`null` или `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` ≤ 254, хранится в нижнем регистре, уникальна среди всех пользователей (409 `email_taken`); `phone` 0–30; `lang` ∈ `ru|kk` (по умолчанию `ru`); `notify` — boolean (по умолчанию `true`).

Неизвестный `/api/*` путь или метод → 404 `not_found`.

## 7. Фото чеков

- Загрузка: `POST /api/entries/:id/attachments`, тело — сырые байты, `Content-Type: image/jpeg`, ≤ 8 МБ (иначе 413 `photo_too_large`, чтение тела прерывается). Проверки: первые байты `FF D8 FF`; размеры из маркера SOF0/SOF1/SOF2 (иначе `photo_invalid`); у записи уже 10 фото → `photo_limit`. CSRF-заголовок обязателен.
- Хранение: `UPLOAD_DIR/<32 hex>.jpg` (имя только случайное, никогда из ввода); запись в `attachments`. Сначала файл во временное имя, затем rename; при ошибке БД файл удаляется.
- Выдача `GET /api/attachments/:id`: проверка прав через запись → объект → клиент; `Content-Type: image/jpeg`, `Content-Disposition: inline`, `Cache-Control: private, max-age=86400`, все заголовки безопасности.
- Удаление записи/объекта/фото удаляет и файлы (после успешного COMMIT; ошибка удаления файла — только в лог).
- **Интерфейс сам сжимает фото перед загрузкой**: `createImageBitmap(file, {imageOrientation:'from-image'})` (фолбэк — `<img>` + `decode()`), длинная сторона ≤ 1600 px, `canvas.toBlob('image/jpeg', 0.82)`. Не удалось декодировать (например, HEIC на компьютере) → ошибка «Не удалось обработать фото. Выберите JPG или PNG.»
- Фото прикладываются к **расходам** (в диалоге дохода блока фото нет). Если у записи уже есть фото и её переключили в доход, фото остаются и показываются.

## 8. Уведомления клиенту

### 8.1. В кабинете

`GET /api/objects/:id` возвращает `seenAt` — прошлый просмотр. Для клиента записи с `updatedAt > seenAt` помечаются: создана после `seenAt` → «Новое», иначе → «Изменено» (при `seenAt = null` отметок нет). В списке объектов у клиента — «Новых записей: N» по `unseenCount`.

### 8.2. Письма (сводка)

- **События** пишутся в `notification_events` в той же транзакции, что и изменение, только если у объекта есть клиент: `entry_created`, `entry_updated` (снимки `before` и `entry`), `entry_deleted` (снимок), `photo_added` (снимок записи + `photos`). Удаление фото события не создаёт.
- **Рассылка**: воркер раз в 60 с (`setInterval(...).unref()`; в тестах — `app.runNotifications()`). Для каждого клиента с `pending`-событиями: если с последнего события прошло ≥ `NOTIFY_DELAY_MINUTES` **или** с первого ≥ `NOTIFY_MAX_DELAY_MINUTES` — собрать одно письмо по всем его объектам.
- **Схлопывание** по `entry_id`: создана и потом изменена → одна строка «новая» с итоговыми данными; создана и удалена → ничего; изменена несколько раз → «было (первое `before`) → стало (последнее)»; изменена и удалена → «удалена». Если после схлопывания писать нечего → события `skipped`.
- **Получатель**: `users.email`, иначе почта последней личности (по `last_login_at`). `notify = 0` или адреса нет → события `skipped`.
- **Ошибки отправки** (`server/notify/worker.js`; класс ошибки — поля `scope`/`temporary`, `server/mail/smtp.js`):
  - *общая* — дело не в письме: нет соединения, TLS, вход, отказ отправителю на `MAIL FROM`, лимит отправки ящика (`4.4.5`/`5.4.5`, «sending limit/quota»), ответ `421` или обрыв связи на любом шаге до точки в конце `DATA`, неверный `MAIL_FROM`/`MAIL_REPLY_TO`, сбой папки `OUTBOX_DIR`. Проход прерывается, рассылка встаёт на паузу, `attempts` не растут, события остаются `pending`. Пауза: временный сбой (сеть, 4xx) — 1, 2, 4 … 30 мин; ошибка настройки (5xx при входе или на `MAIL FROM`, сертификат, нет TLS) — 60 мин. В лог — первая ошибка, дальше не чаще раза в час или при смене причины; восстановление — тоже.
  - *временная ошибка письма* — 4xx на `RCPT`/`DATA` (в том числе `452 4.2.2` — ящик получателя переполнен) или нет ответа на точку в конце `DATA`: `attempts + 1`, повтор этому клиенту не раньше чем через 5 мин, 30 мин, 2 ч, 6 ч; после 5 неудач → `failed` + лог.
  - *постоянная ошибка письма* — 5xx на `RCPT`/`DATA` (например, `550 5.1.1`, `552 5.2.2`), неверный адрес получателя: `attempts + 1` и сразу `failed` + лог.
  - прочие ошибки (без класса): `attempts + 1`, повтор на следующем проходе; после 5 неудач → `failed` + лог.
  - Защита от пробки: если письмо одного клиента 3 раза подряд вызвало общую паузу, в следующих проходах оно идёт последним; если в том же проходе другим клиентам письма ушли, а ему снова общая ошибка — она считается временной ошибкой этого письма.
  - Паузы и сроки повтора хранятся в памяти: после перезапуска (например, с исправленным паролем) — сразу новая попытка.
- **Письмо** — на языке клиента (`users.lang`), `multipart/alternative` (текст + HTML), все данные экранированы. Тема: «Baspana Remont Astana: изменения по объекту «{title}»» (несколько объектов — «Baspana Remont Astana: изменения по вашим объектам»). Тело: приветствие по имени; по каждому объекту — название, строки изменений: `+ 2 500 000 ₸ — Предоплата, 18.12.2026` (доход), `− 1 000 000 ₸ — Сухие смеси, 18.12.2026 (2 фото)` (расход), «Изменено: было … → стало …», «Удалено: …»; затем текущие «Внесено / Потрачено / Остаток» и кнопка-ссылка «Открыть в кабинете» (`PUBLIC_URL/objects/:id`). Внизу: «Чтобы письма не попадали в «Спам», добавьте <адрес> в контакты.» (адрес — из `From` этого письма, в HTML экранирован; воркер берёт его у mailer) и «Не хотите получать такие письма? Отключить уведомления: <ссылка>».
- **Отписка**: при отправке создаётся (если нет) токен, в БД — `notify_token_hash`. Ссылка `PUBLIC_URL/notify/off?t=<token>`. `GET` показывает маленькую HTML-страницу на языке клиента с кнопкой «Отключить уведомления» (форма `POST /notify/off`, токен в скрытом поле) — сам GET ничего не меняет (почтовые сканеры открывают ссылки). `POST` ставит `notify = 0` и показывает «Уведомления отключены. Включить снова можно в кабинете, в настройках.» Заголовки `List-Unsubscribe: <URL>` и `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058, POST на тот же URL с телом `List-Unsubscribe=One-Click` тоже отключает).
- **SMTP-клиент** (`server/mail/`): TLS сразу (`SMTP_SECURE=1`, порт 465) или STARTTLS (587); сертификат сервера проверяется всегда (имя — `SMTP_HOST`, TLS ≥ 1.2). Если сервер не предложил STARTTLS, ни пароль, ни письмо не отправляются — кроме сервера на этом же компьютере (`localhost`, `127.*`, `::1`). `EHLO <host из PUBLIC_URL>`, `AUTH PLAIN` (фолбэк `AUTH LOGIN`), тема в RFC 2047 (UTF-8 base64), тело base64 UTF-8, заголовки `Date`, `Message-ID` (домен — из адреса `From`), `MIME-Version`, `Reply-To` (если задан `MAIL_REPLY_TO`). Таймаут 20 с на команду (ответа на точку в конце `DATA` ждём 60 с). Без `SMTP_HOST` письмо пишется файлом `.eml` в `OUTBOX_DIR` (так удобно проверять локально) и считается отправленным. Проверка настроек одним письмом — `npm run mail:test -- --to адрес@example.com [--lang kk]` (`scripts/test-mail.js`).
- **Срок хранения** (§5.7): в событиях и письмах — содержимое записей, в том числе удалённых, поэтому периодическая чистка (при запуске и раз в 10 минут, вместе с просроченными сессиями) удаляет события не в статусе `pending` с `created_at` старше 14 дней и файлы писем в `OUTBOX_DIR` (только свои имена: `YYYYMMDD-HHMMSS-<12 hex>.eml` и недописанные `….eml.tmp`) с временем изменения старше 14 дней. Время — по часам приложения (`options.now`).

## 9. PDF-отчёт

`GET /api/objects/:id/report.pdf?lang=ru|kk&photos=0|1` (по умолчанию язык пользователя, `photos=0`). Ответ: `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="report-<id>-<YYYY-MM-DD>.pdf"; filename*=UTF-8''<имя на языке отчёта>`, `Cache-Control: no-store`.

**Свой PDF-writer без зависимостей** (`server/pdf/`):
- PDF 1.7, xref-таблица с точными смещениями, `trailer`, `%%EOF`; потоки сжаты `FlateDecode` (`zlib.deflateSync`).
- Шрифты TrueType встраиваются целиком (`FontFile2`, сжатый) как `Type0` + `CIDFontType2`, `Encoding /Identity-H`, `CIDToGIDMap /Identity`, массив `W` с ширинами использованных глифов, `ToUnicode` CMap (текст копируется и ищется). Разбор TTF: `head` (unitsPerEm), `hhea` (ascender, descender, numberOfHMetrics), `hmtx`, `maxp`, `cmap` (форматы 4 и 12). Нет глифа → глиф 0.
- Поиск шрифтов: `PDF_FONT_REGULAR`/`PDF_FONT_BOLD`, иначе первый существующий из: `/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf` (+`DejaVuSans-Bold.ttf`), `/usr/share/fonts/dejavu/DejaVuSans.ttf` (+Bold), `C:/Windows/Fonts/arial.ttf` (+`arialbd.ttf`), `/Library/Fonts/Arial.ttf`, `/System/Library/Fonts/Supplemental/Arial.ttf` (+Bold). Жирного нет → обычный. Ничего нет → 503 `pdf_font_missing`. `.ttc` не поддерживаем.
- JPEG встраивается как есть (`DCTDecode`, размеры и число компонент из SOF).
- Вёрстка: A4 портрет, поля 40 pt, перенос строк по реальной ширине глифов, разрыв страниц, повтор шапки таблицы на новой странице.
- Содержание: логотип `server/assets/logo-pdf.jpg` (ширина ~180 pt) и «Отчёт по объекту»; название, адрес, клиент, дата формирования; уравнение «Внесено − Потрачено = Остаток» (остаток на золотой плашке `#E5B352` с чёрным текстом, при перерасходе — на бордовой `#7A1C25` с белым); таблица «Доходы» (Дата, Описание, Сумма) с итогом; таблица «Расходы» (Дата, Описание, Фото — число, Сумма) с итогом, суммы расходов цветом `#7A1C25`; внизу каждой страницы «Baspana Remont Astana — стр. N из M».
- Оформление — цвета логотипа (§13): под шапкой двойная линия (бордовая `#7A1C25` и золотая `#C8902A`) с ромбами на концах; уравнение — в кремовом поле `#F7EEDF` с двойной золотой рамкой, ромбами в углах и ромбом-застёжкой сверху, знаки `−` и `=` цветом `#8A6116` посередине между концом предыдущей суммы и началом следующей (у `=` — краем плашки), как в кабинете, полоса бордовая (потрачено) и золотая (остаток); ромбы перед заголовками «Доходы», «Расходы» и «Фото чеков»; ромбы по бокам колонтитула. Страница белая, линии тонкие — отчёт печатается и на ч/б принтере. При `photos=1` — приложение «Фото чеков»: каждое фото вписано в страницу (до 2 на страницу), подпись — дата, описание, сумма.
- Все строки — на языке `lang` (`server/i18n`), числа и даты — §3.

## 10. Языки

- Два языка: **русский (`ru`, по умолчанию) и казахский (`kk`)**. Весь интерфейс, письма, PDF, страница отписки и политика конфиденциальности. Данные (названия объектов, описания) не переводятся.
- Интерфейс: словари `public/js/i18n/ru.js` и `kk.js` с **одинаковым набором ключей**; `t(key, params)` с подстановкой `{name}`; множественное число через `Intl.PluralRules` (в казахском форма после числа не меняется). Ошибки API — `errors.<code>`.
- Выбор языка: переключатель «Рус / Қаз» в шапке и на страницах входа/приглашения (кнопки с `aria-pressed`). Сохраняется в `localStorage`; у вошедшего — ещё и `PATCH /api/auth/me {lang}` (чтобы письма и PDF шли на этом языке). Начальный язык: `user.lang` → `localStorage` → `navigator.language` начинается с `kk` → `ru`. `<html lang>` = `ru` / `kk`. Смена языка перерисовывает текущий экран без перезагрузки.
- Сервер: `server/i18n/ru.js`, `kk.js` (одинаковые ключи) для писем, PDF, страницы отписки и политики конфиденциальности (§5.7).
- Тексты на казахском — грамотный литературный язык; ключевые термины единообразно:

| Русский | Қазақша |
|---|---|
| Доход / Доходы | Кіріс / Кірістер |
| Расход / Расходы | Шығыс / Шығыстар |
| Внесено | Төленді |
| Потрачено | Жұмсалды |
| Остаток | Қалдық |
| Перерасход | Артық шығын |
| Объект / Объекты | Нысан / Нысандар |
| Клиент / Клиенты | Клиент / Клиенттер |
| Запись / Записи | Жазба / Жазбалар |
| Дата / Сумма / Описание | Күні / Сомасы / Сипаттамасы |
| Фото чеков | Чек фотолары |
| Скачать PDF | PDF жүктеу |
| Новое / Изменено | Жаңа / Өзгертілді |
| Войти через Google | Google арқылы кіру |
| Вход в кабинет | Кабинетке кіру |
| Выйти | Шығу |
| Сохранить / Отмена / Удалить / Изменить | Сақтау / Болдырмау / Жою / Өзгерту |
| В работе / Завершённые / Все | Жұмыста / Аяқталған / Барлығы |
| Настройки | Баптаулар |
| Уведомления | Хабарламалар |
| Загрузка… | Жүктелуде… |

## 11. `createApp`

```js
// server/app.js
export function createApp(options) {
  // options: {
  //   dbPath: string,                    // ':memory:' допустим
  //   publicUrl?: string,                // по умолчанию 'http://localhost:3000'
  //   trustProxy?: boolean,
  //   devLogin?: boolean,                // §5.6 (Host и NODE_ENV проверяются всё равно)
  //   providers?: {
  //     google?: { clientId, clientSecret, authorizeUrl?, tokenUrl? },   // другие ключи игнорируются
  //   },
  //   uploadDir?: string,                // для ':memory:' по умолчанию — новая папка в os.tmpdir()
  //   outboxDir?: string,                // то же
  //   smtp?: { host, port, secure, user, pass, from },
  //   mailer?: { send({ to, subject, text, html, headers }) → Promise<void>, mode?, senderEmail? },   // подмена для тестов (приоритетнее smtp/outbox);
  //                                      // senderEmail — адрес в строке «добавьте в контакты» письма, при mode: 'smtp' — и User.senderEmail
  //   notifyDelayMinutes?: number,       // 10
  //   notifyMaxDelayMinutes?: number,    // 60
  //   pdfFonts?: { regular: string, bold?: string } | null,   // null → автопоиск §9
  //   now?: () => Date,                  // часы (для тестов уведомлений)
  //   adminEmail?: string, adminName?: string,
  //   privacyOperator?: string,          // §5.7, PRIVACY_OPERATOR
  //   privacyContactEmail?: string,      // §5.7, PRIVACY_CONTACT_EMAIL
  // }
  // returns {
  //   server,                                         // http.Server, ещё НЕ слушает порт
  //   db,                                             // DatabaseSync
  //   createUser({ role, name, email?, phone?, lang?, notify? }) → User,   // синхронно
  //   createInvite(userId) → { token, url, expiresAt },                    // синхронно
  //   runNotifications() → Promise<{ sent, skipped, failed }>,            // один проход воркера
  //   close()                                         // останавливает таймеры, закрывает БД
  // }
}
```

`server/index.js` собирает `options` из env (§2.1). Rate limit и таймеры — внутри экземпляра.

## 12. Демо-данные (`npm run seed:demo`)

Если в БД уже есть пользователи — выход без изменений (`--force` очищает и заполняет заново, включая папку фото). Создаёт владельца **Азина** (`azina@example.com`), 3 клиента (`@example.com`, один с `lang: 'kk'`), 4 объекта (Астана: ЖК, районы Есиль, Алматы, Сарыарка; один `done`), 6–12 записей на объект: предоплата, сухие смеси, электрика, плитка, работа бригады, доставка — целые тенге. Обязательно: объект, где внесено 2 500 000 ₸ и расход 1 000 000 ₸ «Сухие смеси» → остаток 1 500 000 ₸; объект с перерасходом; клиент с двумя объектами; у 2–3 расходов — фото чеков (сгенерировать простые JPEG без зависимостей нельзя — поэтому скопировать `server/assets/logo-pdf.jpg` как «фото» в `UPLOAD_DIR` под случайными именами). Печатает: «Запустите с DEV_LOGIN=1 и войдите на /login под любым демо-пользователем» и ссылку для входа владельца.

## 13. Интерфейс

### Маршруты (History API)

| Путь | admin (Азина) | client |
|---|---|---|
| `/login` | вход | вход |
| `/invite/:token` | вход по ссылке — только через Google | вход по ссылке: «Войти в кабинет» или через Google |
| `/` | список всех объектов | 1 объект → сразу его страница (`replaceState` на `/objects/:id`); 0 → пустое состояние; >1 → список своих |
| `/objects/:id` | объект + «Доход»/«Расход», правка записей, фото, PDF | объект только для чтения, фото, PDF, отметки «Новое» |
| `/clients` | клиенты, их входы, язык и уведомления | → `/` |
| `/settings` | язык | язык + письма о записях |
| `/privacy` | политика конфиденциальности — страница сервера, не интерфейса (§5.7), без входа | то же |

401 от любого запроса → `/login?next=<текущий путь>`; кнопка «Войти через Google» передаёт `next` в `/auth/google/start?next=…`. Уже вошедший на `/login` → `/`.

### Дизайн-система

Стиль логотипа: бордовый домик, золотой орнамент «қошқар мүйіз» (бараньи рога и ромб), надпись BASPANA шрифтом Unbounded, REMONT · ASTANA — Montserrat. Фон белый, текст чёрный. Токены — в `:root` файла `public/css/styles.css`; те же цвета в PDF (§9), письме-сводке и на странице отписки (§8.2).

| Токен | Hex | Роль |
|---|---|---|
| `--burgundy` | `#7A1C25` | главный цвет (бордовый логотипа): основные кнопки, «Расход» и кнопки удаления, активная навигация, панель входа, суммы расходов, плашка «Остаток» при перерасходе |
| `--burgundy-deep` | `#5C121A` | наведение/нажатие на бордовых кнопках |
| `--burgundy-tint` | `#F6E7E5` | подложка ошибок и подтверждения удаления |
| `--gold` | `#E5B352` | второй цвет (золото логотипа): кнопка «Доход», плашка «Остаток», отметка «Новое», остаток на полосе, ромбы. Всегда с чёрным текстом |
| `--gold-press` | `#D9A23A` | наведение на золотую кнопку |
| `--gold-tint` | `#F9E7BF` | строка новой/изменённой записи у клиента |
| `--gold-deep` | `#C8902A` | только украшение: двойная рамка уравнения, двойные линии, кольца ромбов, край подсказки |
| `--gold-ink` | `#8A6116` | знаки `−` и `=` в уравнении, внутренняя обводка плашки «Остаток», граница выбранного «Доход» в переключателе |
| `--cream` | `#F7EEDF` | спокойные поверхности: поле уравнения, выбранный фильтр и язык, подсказки; текст на бордовой панели входа |
| `--cream-soft` | `#FBF7F0` | наведение на строки и спокойные кнопки, подложка фото |
| `--white` | `#FFFFFF` | фон страницы |
| `--black` | `#000000` | основной текст (чистый чёрный, по ТЗ), рамка фокуса |
| `--ink-2` | `#5C524E` | второстепенный текст |
| `--line` | `#E6DACB` | тонкие разделители (украшение) |
| `--line-strong` | `#8C7F78` | границы полей и кнопок |

Белый и кремовый текст — только на бордовом. На золотом — только чёрный. Золотой и `--gold-deep` никогда не несут текст на белом.

**Контраст** (WCAG 2.x, считается по формуле относительной яркости; новые пары цветов — только после такого расчёта):
- Текст — не ниже 4.5:1. Чёрный на белом 21, на `--cream` 18.25, на `--gold` 10.9, на `--gold-press` 9.18, на `--gold-tint` 17.2; белый на `--burgundy` 10.39, на `--burgundy-deep` 13.49; `--cream` на `--burgundy` 9.03; `--gold` на `--burgundy` 5.40; `--burgundy` на белом 10.39, на `--cream` 9.03, на `--burgundy-tint` 8.65; `--ink-2` на белом 7.58, на `--cream` 6.58; `--gold-ink` на белом 5.52.
- Границы и элементы интерфейса — не ниже 3:1 (WCAG 1.4.11): граница поля `--line-strong` 3.87, граница `--gold-ink` 5.52, бордовая граница 10.39, бордовая часть полосы против золотой 5.40, рамка фокуса (чёрная) 21.
- Только украшение, без текста и без смысла: `--gold-deep` на белом 2.81, `--gold` на белом 1.93, `--line`.

**Шрифты** — шрифты логотипа, одна ссылка Google Fonts в `index.html` (`family=Montserrat:wght@400..800&family=Unbounded:wght@500..600&display=swap`, вариативные файлы; CSP уже разрешает `fonts.googleapis.com` и `fonts.gstatic.com`):
- **Montserrat** 400–800 (как REMONT · ASTANA) — все слова, в том числе заголовки. 400 — текст, 500 — подписи, 600 — кнопки, выделение, навигация, 700 — кнопки «Доход»/«Расход», отметки и выбранные состояния, 800 — заголовки (страница, «Доходы»/«Расходы», пустые состояния, формула на панели входа). Есть все казахские буквы ә ғ қ ң ө ұ ү һ і, строчные и заглавные.
- **Unbounded** 500–600 (как BASPANA) — **только цифры**: суммы в таблицах и итогах, числа уравнения, поле «Сумма», сумма в просмотре фото чека. Там только цифры, пробелы, `₸`, `−`, `=` и `%`. 500 — суммы в таблицах и знаки уравнения, 600 — значения уравнения и поле суммы. **Словами Unbounded не пишем**: в нём нет казахских ә ғ қ ң ө ұ ү һ (проверено в браузере), казахские заголовки собирались бы из двух шрифтов. В списке шрифтов сумм Montserrat идёт вторым — страховка.
- Пока шрифты грузятся (`display=swap`) — «Montserrat Fallback» и «Unbounded Fallback» (`@font-face` из локального Arial с `size-adjust` и `ascent-/descent-override` под метрики шрифтов логотипа): вёрстка не прыгает, когда шрифт пришёл. Дальше в списке — `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`.
- Суммы в таблицах — `tabular-nums`, по правому краю.
- Шкала (rem): 0.8125 подпись · 0.875 мелкий · 0.9375 примечание · 1 текст · 1.125 вводный · 1.3125 заголовки «Доходы»/«Расходы» · 1.375 заголовок диалога · заголовок страницы `clamp(1.75rem, …, 2.25rem)`.
- Письмо и страница отписки — Montserrat с системным фолбэком. PDF — шрифты из §9 (DejaVu Sans / Arial): файлов Montserrat и Unbounded в проекте нет. Montserrat (`.ttf`) можно указать в `PDF_FONT_REGULAR`/`PDF_FONT_BOLD`; Unbounded — нельзя (нет казахских букв).

**Орнамент** «қошқар мүйіз» — фрагменты логотипа в `public/img/` (не перерисовывать) и ромб, нарисованный CSS (повёрнутый квадрат) или SVG в `data:` (`--diamond-gold`):

| Файл | Размер | Где |
|---|---|---|
| `ornament-band-gold.webp` | 179×60 | золотая полоса под шапкой (плитка, повтор по горизонтали); отрезок полосы на странице отписки |
| `ornament-band-light.webp` | 179×60 | светлая полоса на бордовой панели входа/приглашения |
| `ornament-motif-gold.webp` | 214×180 | мотив-«застёжка» на верхней рамке уравнения; мотив между двойными линиями в пустых состояниях и на 404 |
| `ornament-motif-light.webp` | 214×180 | светлый мотив для бордовых поверхностей (запас) |

Где орнамент есть:
- **Шапка** — золотая полоса во всю ширину под шапкой, высота 20px (на экране < 720px — 16px), вместо нижней линии. В полосах (и на панели входа) только целые мотивы (`background-repeat: space`), у краёв экрана рог не обрезан, отступы слева и справа одинаковые.
- **Панель входа и приглашения** — светлые полосы над и под логотипом, как кайма на текстиле (на mobile — только нижняя).
- **Уравнение остатка** — единственный смелый элемент: кремовое поле, тонкая двойная рамка `--gold-deep`, четыре маленьких ромба в углах, мотив-застёжка по центру верхней рамки.
- **Заголовки «Доходы» и «Расходы»** — ромб перед словом: у доходов золотая сердцевина, у расходов бордовая; кольца у обоих одинаковые (белое и `--gold-deep`), поэтому и размер один. Левый кончик кольца — ровно на краю содержимого, вровень с рамкой уравнения и линиями таблиц.
- **Пустые состояния и 404** — двойная золотая линия с мотивом посередине (вместо логотипа).
- **PDF** — §9.
- **Письмо-сводка** (§8.2): сверху бордовая полоса 6px, под ней тонкая линия `--gold-deep`, ◆ перед названием компании; итоги — в кремовом блоке с рамкой `--gold-deep`, строка «Остаток» золотая с чёрным текстом (при перерасходе бордовая с белым); кнопка «Открыть в кабинете», ссылка отписки и суммы расходов — бордовые. Шрифт — Montserrat с системным фолбэком.
- **Страница отписки** (§8.2): под логотипом короткий отрезок золотой полосы (рога ◆ рога ◆ рога), бордовая кнопка.
- **Политика конфиденциальности** (§5.7): шапка как в кабинете — домик, надпись и золотая полоса под шапкой; текст на белом, маркеры списков и ссылки бордовые.

Где орнамента нет: строки таблиц, поля форм, рабочая область диалогов, кнопки, тосты.

Логотип — файлы заказчика с прозрачным фоном в `public/img/` (не менять, не перерисовывать):

| Файл | Размер | Где |
|---|---|---|
| `logo-light.webp` | 720×621 | полный логотип на бордовой панели входа/приглашения, ширина ~300px (mobile ~170px), `alt="Baspana Remont Astana"` |
| `logo-dark.webp` | 720×621 | полный логотип на белом (страница отписки) |
| `mark-dark.webp` | 183×144 | домик для белой шапки, высота 36px (mobile 32px) |
| `wordmark-dark.webp` | 506×120 | надпись BASPANA + REMONT · ASTANA справа от домика, высота 30px; на экране < 400px скрыть |
| `mark-light.webp` | 183×144 | домик для бордовых поверхностей (по желанию) |
| `favicon-32.png`, `favicon-48.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png` | квадрат | иконки, `manifest.webmanifest` (name «Baspana Remont Astana», short_name «Baspana», `theme_color`/`background_color`) |

Шапка: `<a href="/">` с `mark-dark.webp` + `wordmark-dark.webp`, у ссылки `aria-label` «Baspana Remont Astana — на главную» (переводится), у картинок `alt=""`. `<title>`: «Объекты — Baspana Remont Astana» и т. п. (переводится). `<meta name="theme-color" content="#7A1C25">`.

Главный визуальный элемент — **уравнение остатка** над таблицами:

```
                                   ◆ мотив қошқар мүйіз на рамке
╔═ кремовое поле, двойная рамка --gold-deep, ромбы в углах ════════════════╗
Внесено              Потрачено              Остаток
2 500 000 ₸    −     1 000 000 ₸     =     ┃ 1 500 000 ₸ ┃   ← золотая плашка, чёрный текст
[███████ бордовый 40 % ███████|░░░░░░░░ золотой 60 % ░░░░░░░░░░░░]
Потрачено 40 % внесённых денег
╚══════════════════════════════════════════════════════════════════════════╝
```

- Числа — Unbounded 600, размер от ширины блока (container query): примерно 20–44px в одну строку, 16–28px в столбик. `−` и `=` — Unbounded 500 цветом `--gold-ink`. Подписи — Montserrat 600, `--ink-2`.
- Узкий блок (< 600px) — три строки: подпись слева, сумма справа; «Остаток» — золотая плашка. На 320px подписи не рвутся посреди слова.
- Длинные суммы — шрифт на ступень меньше (`equationSizeClass` в `public/js/ui/equation.js`, по числу знаков самой длинной суммы вместе с пробелами, `−` и `₸`): 8 цифр (12 знаков, «13 000 000 ₸») — `equation--long`, 9 цифр (13–14 знаков) — `equation--xlong`, от 10 цифр (от 15 знаков) — `equation--xxlong`. Так подписи «Потрачено»/«Жұмсалды» помещаются целиком на 320–360px вплоть до наибольшей суммы, а на планшете плашка «Остаток» не уходит отдельной строкой.
- Нижние ромбы рамки не попадают под подпись: снизу у поля отступ не меньше 32px.
- Полоса: бордовая = потрачено/внесено, золотая = остаток. Внесено 0 — пустая полоса (`--line`), «Денег пока не вносили».
- Перерасход: плашка «Остаток» — `--burgundy`, белый текст; полоса целиком бордовая; подпись бордовым: «Расходы больше внесённых денег на 300 000 ₸».
- Для клиента под уравнением: «Остаток — деньги, которые вы внесли и которые ещё не потрачены на ваш объект.»
- Длинные казахские слова не должны ломать вёрстку (`overflow-wrap: anywhere` для подписей, `hyphens: auto`).

Правила:
- Подписи в обычном регистре. Никаких надписей капсом (кроме логотипа-картинки), «надзаголовков», разделителей « · », моноширинных подписей, стрелок «→» в кнопках.
- Не резать всё на одинаковые карточки с тенью. Списки и таблицы — строки с линиями `--line`. Скругления: 6px у полей и кнопок (3–5px у мелких деталей: отметки, плашка «Остаток», полоса уравнения), 16px сверху у нижней шторки, больше нигде.
- Смелость — одна: уравнение остатка в золотой рамке с орнаментом. Ярко ещё только бордовая панель входа и кнопки «Доход»/«Расход». Остальное спокойное.
- CSS — БЭМ (`block__element--modifier`), без `!important`, без inline-стилей (их запрещает CSP).
- Анимация — только как ответ на действие и только при `prefers-reduced-motion: no-preference`.
- Видимый `:focus-visible` (2px `--black` + отступ; у строк-ссылок в списках и таблицах «Доходы»/«Расходы» рамка по бокам вынесена на 4px в поле страницы, чтобы не ложиться на первые буквы), цели касания ≥ 44px (строка в списках объектов и клиентов — ссылка на всю строку), контраст — см. выше, поля ввода `font-size ≥ 16px`. На 320px нет горизонтальной прокрутки.

### Экраны

**Шапка.** Белая, снизу — золотая полоса орнамента (вместо линии). Активный пункт навигации — бордовый с бордовой линией снизу. Слева — логотип. Admin: «Объекты», «Клиенты». Справа — переключатель «Рус / Қаз», имя пользователя (ссылка на `/settings`) и «Выйти». Клиент без Google (`hasGoogle: false`) перед выходом (и здесь, и в «Настройках») видит диалог «Выйти из кабинета?» — «После выхода, чтобы войти снова, понадобится новая ссылка от Baspana Remont Astana.» — с кнопками «Выйти» и «Отмена» (фокус на «Отмена»). На мобильном — одна строка, без бургер-меню (имя можно скрыть, оставив ссылку-иконку настроек с `aria-label`).

**Вход** (`/login`). Desktop: слева бордовая (`--burgundy`) панель со светлыми полосами орнамента сверху и снизу, с `logo-light.webp` и под ним формулой «Внесено − Потрачено = Остаток» крупным Montserrat 800 (слова кремовые, `−`, `=` и «Остаток» золотые); справа на белом — переключатель языка, «Вход в кабинет», «Войдите через аккаунт Google, который вы сообщили Baspana Remont Astana.» и кнопка «Войти через Google» (~360px, высота 48px) — белая, рамка `--line-strong`, цветная «G». Значок — `public/img/google.svg` (по официальному глифу). Сразу под кнопкой — строка мелким шрифтом «Входя, вы соглашаетесь с обработкой персональных данных по политике конфиденциальности.» (ссылка на `/privacy`, §5.7), ниже — подсказка для клиентов без Google: «Нет аккаунта Google или доступа? Попросите Baspana Remont Astana прислать в WhatsApp ссылку для входа.» (она есть и когда Google не настроен). Google не настроен и dev-входа нет: «Вход пока не настроен. Владельцу: добавьте ключи Google на сервере — инструкция в README.» Ошибка `?error=` — строкой над кнопкой на `--burgundy-tint`:
- `no_access` — «Этот аккаунт не привязан к кабинету. Попросите Baspana Remont Astana добавить вашу почту или прислать ссылку для входа.»
- `cancelled` — «Вход отменён.»
- `expired` — «Время на вход истекло. Попробуйте ещё раз.»
- `failed` — «Не удалось войти через Google. Попробуйте ещё раз.» (без `provider` — «Не удалось войти. Попробуйте ещё раз.»)
- `invite_invalid` — «Ссылка для входа недействительна или устарела. Попросите новую.»
- `too_many` — «Слишком много попыток. Подождите 15 минут.»
`devLogin: true` — ниже блок с пунктирной рамкой «Режим разработки» и кнопками «Войти как {имя} ({владелец|клиент})».
Mobile: бордовая полоса сверху с `logo-light.webp` ~170px и светлой полосой орнамента по нижнему краю (без формулы), ниже остальное.

**Вход по ссылке** (`/invite/:token`). Та же раскладка, заголовок вкладки «Вход по ссылке». `GET /api/invites/:token` (только чтение: превью мессенджеров ссылку не гасят, §5.3). Валидно — «Здравствуйте, {name}!», дальше по `linkLogin`:
- **ссылка клиента** (`linkLogin: true`): если в ответе есть `senderEmail` — мелко: «Письма о новых записях будут приходить с адреса {email} — добавьте его в контакты, чтобы они не попадали в «Спам».» Основная кнопка «Войти в кабинет» (бордовая, высота 48px, как кнопка Google) → `POST /api/invites/:token/login`; после успеха — `/` с заменой записи в истории (токена нет ни в адресной строке, ни в истории). Под ней «Войти через Google» с `?invite=<token>` и строка «Вход сохранится на этом устройстве. Чтобы входить с любого устройства без новой ссылки — войдите через Google.» (Google не настроен — только «Войти в кабинет», без этой строки). Ниже — строка о политике конфиденциальности, как на `/login`. Ответ 404 — экран «недействительна»; другая ошибка — строкой над кнопками, кнопка снова доступна;
- **ссылка владельца** (`linkLogin: false`): «Для входа нужен аккаунт Google (например, почта Gmail). Войдите через него — он привяжется к кабинету владельца, а дальше вход будет в одно нажатие.» и только «Войти через Google» с `?invite=<token>`, под ней строка о политике конфиденциальности.
Невалидно: «Ссылка не работает», «Ссылка для входа недействительна или устарела. Попросите новую.» + «Перейти ко входу».
На этом устройстве уже есть вход (`GET /api/auth/me` при запуске вернул пользователя): ссылка невалидна (обычно клиент снова открыл ту же ссылку из WhatsApp) — сразу `/` с заменой записи в истории, без «Попросите новую»; ссылка валидна — после «Здравствуйте, {name}!» строка «Вы уже вошли в кабинет как {имя вошедшего}.» (у ссылки клиента дальше: «Вход по этой ссылке израсходует её и заменит текущий вход на этом устройстве.») и кнопка «Открыть кабинет» (`/` с заменой записи в истории, ссылка не тратится), ниже — кнопки входа как обычно. Ответ 404 на «Войти в кабинет» при уже имеющемся входе — тоже сразу `/`.

**Объекты (admin).** «Объекты» и количество; «Новый объект»; переключатель «В работе / Завершённые / Все» (по умолчанию «В работе»); поиск по названию, адресу, клиенту. Desktop — таблица: Объект (название + адрес мельче), Клиент, Внесено, Потрачено, Остаток (жирно, Unbounded; отрицательный — бордовым), Последняя запись. Вся строка ведёт на объект. Mobile — строки: название, клиент, справа остаток. Пусто: «Объектов пока нет. Создайте первый — кнопка «Новый объект».» Список объектов клиента (>1) — то же без колонки «Клиент», с отметкой «Новых записей: N».

**Объект.** «Все объекты» (admin, и client при >1 объекте). Название, адрес, клиент. Кнопки справа: «Скачать PDF» (обе роли; маленькое меню: «Отчёт» и «Отчёт с фото чеков» — второй пункт только если фото есть; обычные ссылки `<a href="/api/objects/:id/report.pdf?lang=<текущий>&photos=0|1" download>`), у admin — «Изменить» (диалог: название, адрес, клиент из списка + «Без клиента», статус «В работе/Завершён», внизу «Удалить объект» с подтверждением «Удалить объект и все его записи? Это нельзя отменить.»). Затем уравнение остатка. Затем **две таблицы — «Доходы» и «Расходы»**:
- У каждой — заголовок с итогом («Доходы 2 500 000 ₸», «Расходы 1 000 000 ₸»). Desktop (≥ 960px): рядом, «Доходы» слева, «Расходы» справа. Уже — одна под другой: сначала «Расходы», потом «Доходы». Внутри — по дате убыв.
- Колонки: Дата, Описание, Сумма (справа, tabular-nums); у расходов перед суммой — значок чека с числом фото (кнопка, `aria-label` «Фото чеков: 2»), открывает просмотр; у admin — кнопка правки (карандаш, `aria-label` «Изменить запись»). Заголовки «Доходы»/«Расходы» — Montserrat 800 с ромбом орнамента перед словом (золотой у доходов, бордовая сердцевина у расходов), итог — Unbounded. Суммы доходов — чёрные; суммы расходов и итог «Расходы» — `--burgundy`.
- Отметки для клиента: «Новое» / «Изменено» — маленькая золотая метка (чёрный текст) у описания, строка на `--gold-tint`; на такой строке у метки тонкая обводка `--gold-ink`, иначе золото на золотистом сливается.
- admin: «Доход» (золотая, чёрный текст, знак +) — в заголовке «Доходы»; «Расход» (бордовая, белый текст, знак −) — в заголовке «Расходы». На mobile обе ещё и в **закреплённой нижней панели** на всю ширину, высота ≥ 56px, `env(safe-area-inset-bottom)`; контент не перекрывается.
- Mobile: строки — описание (переносится) и дата под ним мелко, справа сумма. У admin нажатие на строку открывает правку.
- Пусто: admin — «Доходов пока нет. Нажмите «Доход», когда клиент внесёт деньги.» / «Расходов пока нет. Нажмите «Расход», когда оплатите материалы или работы.»; client — «Пока нет.»

**Просмотр фото** (`<dialog>`): фото по ширине экрана (`object-fit: contain`), подпись — дата, описание, сумма; «Предыдущее»/«Следующее» (стрелки клавиатуры, свайп на mobile), «Закрыть», Esc. Изображения из `/api/attachments/:id`, `loading="lazy"`, `alt` = «Фото чека: {описание}».

**Диалог записи** (`<dialog>` + `showModal()`; mobile — нижняя шторка, `max-height: 90dvh`, прокрутка; desktop — по центру, ~480px). Заголовок: «Новый доход» / «Новый расход» / «Изменить доход» / «Изменить расход». Переключатель «Доход / Расход». Поля: «Сумма» (крупно, `inputmode="numeric"`, суффикс ₸, автофокус, разряды пробелами), «Описание» (обязательно, вручную, `<textarea>` на 2 строки, без готовых вариантов), «Дата» (`type="date"`, сегодня). Для расхода — блок «Фото чеков»: кнопка «Добавить фото» (`<input type="file" accept="image/*" multiple>`, без `capture`, чтобы на телефоне был выбор «камера / галерея»), миниатюры новых (через `URL.createObjectURL`, освобождать) и уже загруженных, у каждой — «Убрать» (×, `aria-label`). «Сохранить» и «Отмена». Сохранение: сначала запись (POST/PATCH), затем по очереди загрузка новых фото с текстом «Загружаем фото 1 из 3…», затем удаление убранных; ошибка одного фото не теряет запись — сообщение и возможность повторить. В правке — «Удалить запись» с подтверждением на месте («Удалить запись?» → «Удалить» / «Не удалять»). Ошибки сервера с `field` — под полем. Во время сохранения кнопка заблокирована. Esc и «Отмена» закрывают. Тосты: «Доход добавлен», «Расход добавлен», «Запись сохранена», «Запись удалена»; итоги и таблицы обновляются без перезагрузки.

**Клиенты (admin).** Список: Имя, Телефон, Как входит (входы Google с почтой; ниже мелко «Последний вход: {дата}, по ссылке» / «Последний вход: {дата}, через Google» или «Ещё не входил(а)»; действующая ссылка — «Ссылка для входа до {дата}»), Письма (почта, куда уходят, или «Выключены»/«Нет почты»), Объекты (число). «Новый клиент» → диалог: «Имя», «Телефон», «Почта Google» (подсказка «Если клиент войдёт с этой почтой, доступ откроется сам. На эту же почту придут уведомления.»), «Язык» (Рус/Қаз), «Отправлять письма о новых записях» (флажок, по умолчанию включён). После создания — «Клиент добавлен. Отправьте ссылку для входа — по ней клиент войдёт в кабинет без пароля.» и ссылка для входа: поле только для чтения, «Скопировать» (тост «Ссылка скопирована») и «Отправить в WhatsApp» (`https://wa.me/<цифры телефона>?text=…`, без телефона — `https://wa.me/?text=…`; текст на языке клиента: «Здравствуйте, {name}! Это Baspana Remont Astana. Отправляем ссылку на кабинет с расходами по вашему ремонту. Откройте её и нажмите «Войти в кабинет» — пароль не нужен. Ссылка сработает один раз и действует 7 дней. Ссылка для входа: {url}»; на казахском — «… Оны ашып, «Кабинетке кіру» батырмасын басыңыз — құпиясөз қажет емес. Сілтеме бір рет қана жұмыс істейді және 7 күн жарамды. Кіру сілтемесі: {url}»; Google в сообщении не упоминается; если у владельца есть `User.senderEmail` и клиенту включены письма (флажок в диалоге), перед «Ссылка для входа: {url}» — фраза со страницы входа по ссылке «Письма о новых записях будут приходить с адреса {email} — …», ссылка остаётся в конце), подпись «Ссылка действует 7 дней и сработает один раз.» Правка: те же поля; «Как входит»: последний вход (дата и способ или «Ещё не входил(а)»), входы Google с «Отвязать» или «Google не привязан», «Активных входов: N» и при N > 0 — «Выйти на всех устройствах» (подтверждение на месте «Выйти на всех устройствах клиента? Чтобы снова попасть в кабинет, ему придётся войти через Google или по новой ссылке.» → `DELETE /api/clients/:id/sessions`, тост «Клиент вышел на всех устройствах»); «Отвязать» — подтверждение «Отвязать этот вход? Клиент выйдет на всех устройствах. Войти снова он сможет по новой ссылке, а через Google — только если на странице ссылки нажмёт «Войти через Google».» (сервер удаляет все сессии клиента, в том числе созданные входом по ссылке: способ входа у сессии не хранится; «Активных входов» становится 0); если почта в карточке совпадает с почтой этого входа, добавляется «Почта {email} тоже будет убрана из карточки — иначе клиент снова вошёл бы по ней.», и после отвязки поле «Почта Google» очищается; «Новая ссылка для входа»; «Удалить клиента» с подтверждением «Клиент потеряет доступ. Его объекты и записи останутся.» Тосты «Клиент добавлен», «Клиент сохранён», «Клиент удалён», «Вход отвязан», «Клиент вышел на всех устройствах». В демо колонки «Как входит», раздела «Как входит» и ссылок для входа нет.

**Настройки** (`/settings`). «Язык»: Рус / Қаз. Для клиента — «Письма о новых записях»: переключатель и строка «Письма приходят на {email}» или «Почта не указана — попросите Baspana Remont Astana её добавить.» Если письма клиенту идут (включены и адрес есть) и в `user` есть `senderEmail` — под ней мелко: «Письма приходят с адреса {email}. Если письмо попало в «Спам», откройте его и нажмите «Не спам», а адрес добавьте в контакты.» (на казахском кнопка Gmail — «Спам емес»; в демо строки нет). «Аккаунт»: имя, почта и «Выйти» — клиенту без Google с тем же подтверждением, что в шапке (в демо раздела нет). Тост «Настройки сохранены». Внизу — ссылка «Политика конфиденциальности» (§5.7).

**Состояния.** Загрузка — «Загрузка…» без мигания; ошибка сети — «Не удалось загрузить данные. Проверьте интернет» + «Повторить»; тосты в `aria-live="polite"`.

### Клиентский слой API (`public/js/api.js`)

`fetch` с `credentials: 'same-origin'`, `X-Requested-With: fetch` и (если тело JSON) `Content-Type: application/json`; загрузка фото — `Content-Type: image/jpeg`, тело — Blob. Ошибка → `ApiError { status, code, message, field }` (message — перевод `errors.<code>` или `error`). 401 → `/login?next=…`. Переходы на `/auth/*` и скачивание PDF — обычной навигацией, не `fetch`.
