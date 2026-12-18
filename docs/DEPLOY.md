# Установка кабинета на VPS (PS.kz, Hoster.kz) с бесплатным сертификатом

Инструкция для тех, кто никогда не настраивал сервер. Достаточно по порядку копировать команды. Подойдёт любой VPS с **Ubuntu 24.04 LTS**, например у PS.kz или Hoster.kz.

Что получится:

```
Браузер ──HTTPS──▶ nginx (порты 80/443, сертификат Let's Encrypt)
                      │
                      ▼
               кабинет на Node.js (127.0.0.1:3000, служба systemd)
                      │
                      ▼
   /opt/baspana/data: app.db (база), uploads/ (фото чеков)
```

**Обозначения.** В командах ниже замените:

| В тексте | На что заменить |
|---|---|
| `cabinet.example.kz` | адрес кабинета, например `cabinet.ваш-домен.kz` |
| `example.kz` | ваш домен |
| `203.0.113.10` | IP-адрес вашего VPS |
| `deploy` | имя пользователя для входа на сервер (можно оставить `deploy`) |
| `azina@gmail.com` | почта Gmail, с которой Азина будет входить |

Строки, начинающиеся с `#`, — пояснения, их вводить не нужно.

---

## 0. Что купить

1. **VPS (виртуальный сервер)** с Ubuntu 24.04 LTS. Кабинету хватит самого маленького тарифа: **1 vCPU, 1–2 ГБ памяти, 20 ГБ SSD** и один IPv4-адрес. У PS.kz и Hoster.kz серверы стоят в Казахстане. После оплаты в панели или в письме будут **IP-адрес, логин (обычно `root`) и пароль**.
2. **Домен**, например `.kz`. Удобнее брать у того же провайдера, тогда DNS настраивается в той же панели.
   - Сайт на домене `.kz` по правилам nic.kz обязан работать **на сервере в Казахстане**. VPS у PS.kz и Hoster.kz это требование выполняют.
   - При регистрации `.kz` спрашивают «адрес серверного оборудования», то есть IP сервера и его адрес. Поэтому сначала купите VPS, а потом домен. Адрес дата-центра подскажет провайдер.
3. **Почта для уведомлений** (по желанию, можно позже) — см. раздел «Почта» в [README](../README.md).

Цены меняются, поэтому смотрите их на сайтах провайдеров. Сертификат Let's Encrypt бесплатный и продлевается сам.

---

## 1. Направить домен на сервер (DNS)

В панели провайдера откройте домен, затем «DNS» / «Управление DNS-записями», и добавьте запись:

| Тип | Имя | Значение | TTL |
|---|---|---|---|
| A | `cabinet` | `203.0.113.10` | по умолчанию |

Тогда кабинет будет на `cabinet.example.kz`. Если хотите кабинет прямо на `example.kz`, укажите имя `@` и дальше везде пишите `example.kz`.

Если у VPS нет IPv6, **не добавляйте** запись AAAA для этого имени. Если такая запись уже есть и указывает не на ваш сервер, удалите её, иначе не получится выпустить сертификат.

Проверка (на своём компьютере: Windows — PowerShell, macOS — Терминал):

```
nslookup cabinet.example.kz
```

В ответе должна появиться строка `Address: 203.0.113.10`. Изменение может дойти через несколько минут, а иногда через несколько часов. Пока его нет, можно делать шаги 2–8.

---

## 2. Первый вход на сервер (SSH)

**Windows 10/11:** откройте PowerShell (Пуск → «PowerShell»). **macOS:** откройте «Терминал». Команда одинаковая:

```
ssh root@203.0.113.10
```

- При первом входе спросят `Are you sure you want to continue connecting?`. Напечатайте `yes` и нажмите Enter.
- Введите пароль из письма провайдера. **Символы при вводе не видны**, это нормально.
- Если провайдер выдал другого пользователя (например, `ubuntu`), входите под ним и ставьте `sudo` перед командами шага 3.

Вставка текста в окно: в PowerShell / Windows Terminal — правая кнопка мыши или `Ctrl+V`, в Терминале macOS — `Cmd+V`.

---

## 3. Обновление системы, пользователь, файрвол

Команды выполняются от `root` (после шага 2):

```bash
# Обновить систему (если появится окно с вопросами — нажмите Enter, оставив варианты по умолчанию)
apt update && apt upgrade -y

# Часовой пояс Астаны (UTC+5): тогда время в журналах и расписании копий будет местным
timedatectl set-timezone Asia/Almaty

# Пользователь для работы на сервере. Команда спросит пароль, его нужно запомнить.
# Остальные вопросы (имя, телефон…) можно пропустить, нажимая Enter.
adduser deploy
usermod -aG sudo deploy

# Файрвол: пока разрешаем только SSH (веб-порты откроем после установки nginx)
ufw allow OpenSSH
ufw enable
# на вопрос «Proceed with operation (y|n)?» ответьте y
ufw status
```

Если после обновления существует файл `/var/run/reboot-required`, перезагрузите сервер и через минуту войдите снова:

```bash
ls /var/run/reboot-required && reboot
# «No such file or directory» значит, что перезагрузка не нужна
```

Теперь **не закрывая окно с root**, откройте второе окно PowerShell / Терминала и проверьте вход новым пользователем:

```
ssh deploy@203.0.113.10
```

Если вход прошёл, окно с root можно закрыть. **Дальше всё делается под `deploy`**: команды с `sudo` спросят пароль пользователя `deploy`.

У некоторых провайдеров есть свой файрвол в панели управления. Если он включён, откройте в нём порты 22, 80 и 443.

<details>
<summary>По желанию: вход по ключу вместо пароля</summary>

На своём компьютере, Windows (PowerShell):

```powershell
ssh-keygen -t ed25519
type $HOME\.ssh\id_ed25519.pub | ssh deploy@203.0.113.10 "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
```

macOS:

```bash
ssh-keygen -t ed25519
ssh-copy-id deploy@203.0.113.10
```

После этого `ssh deploy@203.0.113.10` не будет спрашивать пароль сервера.
</details>

---

## 4. Установка программ

```bash
# Node.js 24 LTS из официального репозитория NodeSource (в Ubuntu 24.04 есть только старый Node 18)
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
sudo -E bash /tmp/nodesource_setup.sh
sudo apt install -y nodejs
node -v
# должно быть v24.…

# nginx (веб-сервер), certbot (бесплатный сертификат), шрифты DejaVu (для PDF с казахскими буквами),
# sqlite3 (для резервных копий базы)
sudo apt install -y nginx certbot python3-certbot-nginx fonts-dejavu-core sqlite3

# Открыть веб-порты 80 и 443
sudo ufw allow 'Nginx Full'
sudo ufw status
```

Node.js 22 (от 22.13) тоже подходит (вместо `setup_24.x` тогда `setup_22.x`), но его поддержка заканчивается весной 2027 года. Кабинет разрабатывался на Node.js 24.

Проверьте шрифты: в выводе должны быть `DejaVuSans.ttf` и `DejaVuSans-Bold.ttf`.

```bash
ls /usr/share/fonts/truetype/dejavu/
```

---

## 5. Загрузка кабинета на сервер

### 5.1. Служебный пользователь и папка (на сервере)

Кабинет будет работать от отдельного пользователя `baspana`, у которого нет пароля и права входа.

```bash
sudo adduser --system --group --home /var/lib/baspana baspana
sudo mkdir -p /opt/baspana
sudo chown baspana:baspana /opt/baspana
```

### 5.2. Архив проекта (на своём компьютере)

Архив собирается **без** папки `data` (там локальная база и демо-данные) и без `.env` (там секреты).

**Windows (PowerShell)**, где `C:\путь\к\Azinas-Landing-Page` — папка проекта:

```powershell
cd "C:\путь\к\Azinas-Landing-Page"
tar -czf $HOME\baspana.tar.gz --exclude=./data --exclude=./.env --exclude=./.git --exclude=./.claude --exclude=./node_modules .
scp $HOME\baspana.tar.gz deploy@203.0.113.10:/tmp/
```

**macOS (Терминал):**

```bash
cd ~/путь/к/Azinas-Landing-Page
COPYFILE_DISABLE=1 tar -czf ~/baspana.tar.gz --exclude=./data --exclude=./.env --exclude=./.git --exclude=./.claude --exclude=./node_modules .
scp ~/baspana.tar.gz deploy@203.0.113.10:/tmp/
```

### 5.3. Распаковка (на сервере)

```bash
sudo -u baspana tar -xzf /tmp/baspana.tar.gz -C /opt/baspana
rm /tmp/baspana.tar.gz
ls -la /opt/baspana
```

В списке должны быть `server`, `public`, `scripts`, `package.json` и `.env.example`, а папки `data` быть не должно. **`npm install` не нужен**: у кабинета нет сторонних пакетов.

<details>
<summary>Другой способ: если проект лежит в git-репозитории</summary>

```bash
sudo apt install -y git
sudo -u baspana git clone https://github.com/ВАШ-АККАУНТ/ВАШ-РЕПОЗИТОРИЙ.git /opt/baspana
```

Для закрытого репозитория понадобится токен доступа или ключ развёртывания (deploy key).
</details>

---

## 6. Настройки (`.env`)

```bash
sudo -u baspana cp /opt/baspana/.env.example /opt/baspana/.env
sudo chmod 600 /opt/baspana/.env
sudo nano /opt/baspana/.env
```

> **Как работать в nano.** Стрелками перейдите к нужной строке и исправьте значение. Сохранить: `Ctrl+O`, затем Enter. Выйти: `Ctrl+X`. Вставить текст: правая кнопка мыши (Windows) или `Cmd+V` (macOS).

Добавьте в начало файла строку `NODE_ENV=production` и поменяйте значения так:

```
NODE_ENV=production
PORT=3000
HOST=127.0.0.1
PUBLIC_URL=https://cabinet.example.kz
TRUST_PROXY=1
DEV_LOGIN=0

GOOGLE_CLIENT_ID=…из Google Cloud Console…
GOOGLE_CLIENT_SECRET=…

SMTP_HOST=smtp.yandex.ru
SMTP_PORT=465
SMTP_SECURE=1
SMTP_USER=noreply@example.kz
SMTP_PASS=пароль-приложения
MAIL_FROM=Baspana Remont Astana <noreply@example.kz>
```

- `PUBLIC_URL` — точный адрес кабинета: `https://`, без `/` в конце. Из него строятся адрес возврата Google, ссылки-приглашения и ссылки в письмах.
- `HOST=127.0.0.1` — кабинет доступен только через nginx, а не напрямую из интернета.
- `TRUST_PROXY=1` — кабинет стоит за nginx, и реальный IP посетителя берётся из заголовка nginx (для защиты от перебора).
- `DEV_LOGIN` должен быть `0`. (Даже если оставить `1`, при `https://` в `PUBLIC_URL` или `NODE_ENV=production` кабинет его отключит и напишет об этом в журнал, но лучше не оставлять.)
- Как получить ключи Google, описано в [README → «Вход через Google»](../README.md#вход-через-google-настройка). На сервер добавьте адрес `https://cabinet.example.kz/auth/google/callback` (шаг 11).
- Если почта пока не настроена, оставьте `SMTP_HOST` пустым. Тогда письма будут складываться в `/opt/baspana/data/outbox/`.
- `ADMIN_EMAIL` оставьте пустым: владельца создадим командой на шаге 7.

Проверка прав: должно быть `-rw-------` и владелец `baspana`.

```bash
sudo ls -l /opt/baspana/.env
```

---

## 7. Владелец кабинета (Азина)

```bash
cd /opt/baspana
sudo -u baspana -H npm run admin -- --email azina@gmail.com --name "Азина"
```

Ответ будет примерно такой:

```
Создан владелец: Азина <azina@gmail.com>
…
  https://cabinet.example.kz/invite/Abc…xyz
```

Азина сможет войти кнопкой «Войти через Google» с этой почтой. **Сохраните ссылку-приглашение** (14 дней, один раз): она нужна, если Азина будет входить через аккаунт Google с другой почтой. Команду можно повторить в любой момент, чтобы получить новую ссылку. Данные при этом не теряются.

---

## 8. Автозапуск (служба systemd)

Проверьте, где установлен Node.js. Должно быть `/usr/bin/node`:

```bash
command -v node
```

Создайте службу. Скопируйте блок целиком, от `sudo tee` до `EOF` включительно:

```bash
sudo tee /etc/systemd/system/baspana.service > /dev/null <<'EOF'
[Unit]
Description=Baspana Remont Astana cabinet
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=baspana
Group=baspana
WorkingDirectory=/opt/baspana
Environment=NODE_ENV=production
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/index.js
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
EOF
```

Остальные настройки кабинет читает сам из `/opt/baspana/.env`, поэтому `EnvironmentFile` не нужен. `ExecStart` повторяет команду `npm start` из `package.json`. Если `command -v node` показал другой путь, поправьте `ExecStart`.

Включить и запустить:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now baspana
sudo systemctl status baspana
# выход из просмотра статуса — клавиша q
```

Должно быть `Active: active (running)`. Журнал (сообщения кабинета):

```bash
sudo journalctl -u baspana -n 50 --no-pager
# в реальном времени (выход — Ctrl+C):
sudo journalctl -u baspana -f
```

При запуске в журнале видно: адрес кабинета, путь к базе, куда идут письма (SMTP или папка outbox) и через кого работает вход («Вход через: Google»). Проверка изнутри сервера:

```bash
curl -s http://127.0.0.1:3000/api/auth/providers
# ожидается: {"providers":[{"id":"google","name":"Google"}],"devLogin":false}
```

Миграции базы применяются сами при запуске, файл `/opt/baspana/data/app.db` появляется автоматически.

---

## 9. nginx

```bash
sudo nano /etc/nginx/sites-available/baspana
```

Вставьте следующий текст и замените `cabinet.example.kz` на свой адрес:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name cabinet.example.kz;

    # Фото чеков: кабинет принимает до 8 МБ, здесь с запасом
    client_max_body_size 10m;

    # Сжатие текстовых файлов
    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_min_length 1024;
    gzip_types text/css text/javascript application/javascript application/json application/manifest+json image/svg+xml text/plain;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        # Обязательно: без Host кабинет отклонит сохранение данных (ошибка «Запрос отклонён»)
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

Порт в `proxy_pass` (3000) должен совпадать с `PORT` в `.env`.

Включить сайт, убрать стандартную страницу nginx, проверить и применить:

```bash
sudo ln -s /etc/nginx/sites-available/baspana /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
# должно быть: syntax is ok … test is successful
sudo systemctl reload nginx
```

Откройте в браузере `http://cabinet.example.kz/login`: должна появиться страница входа. Войти пока не получится, сначала нужен сертификат.

---

## 10. Бесплатный сертификат (HTTPS)

DNS из шага 1 уже должен работать (`nslookup` показывает IP сервера).

```bash
sudo certbot --nginx -d cabinet.example.kz --redirect
```

Certbot спросит:
- почту для важных уведомлений — введите свою;
- согласие с условиями Let's Encrypt — `Y`;
- рассылку EFF — по желанию (`N`).

В конце должно быть `Successfully deployed certificate`. Certbot сам дописал в `/etc/nginx/sites-available/baspana` настройки HTTPS и **перенаправление с http на https**.

Сертификат действует ограниченное время и **продлевается автоматически**. Проверка таймера и пробное продление:

```bash
systemctl list-timers | grep certbot
sudo certbot renew --dry-run
# ожидается: Congratulations, all simulated renewals succeeded
```

Откройте `https://cabinet.example.kz`: в адресной строке должен быть замок.

---

## 11. Google для настоящего адреса

В Google Cloud Console → «Google Auth Platform» → «Clients» → ваш клиент → «Authorized redirect URIs» должен быть адрес:

```
https://cabinet.example.kz/auth/google/callback
```

Адрес `http://localhost:3000/auth/google/callback` можно оставить для проверки на компьютере. Приложение должно быть опубликовано («Audience» → «In production»), иначе войдут только тестовые пользователи. Подробно — в README.

**После любого изменения `.env` перезапустите кабинет:**

```bash
sudo systemctl restart baspana
curl -s http://127.0.0.1:3000/api/auth/providers
sudo journalctl -u baspana -n 20 --no-pager
```

В ответе `curl` должен быть `{"providers":[{"id":"google","name":"Google"}],"devLogin":false}`, а в журнале — строка «Вход через: Google». Пустой список `providers` значит, что `GOOGLE_CLIENT_ID` или `GOOGLE_CLIENT_SECRET` не заполнены.

---

## 12. Проверка всего

1. `https://cabinet.example.kz` открывается с замком, а `http://cabinet.example.kz` перенаправляет на https.
2. Вход для разработки снаружи недоступен. Команда ниже должна вернуть `{"code":"not_found",…}`:
   ```bash
   curl -s https://cabinet.example.kz/api/auth/dev-users
   ```
3. Азина входит через «Войти через Google» и видит «Объекты».
4. «Клиенты» → «Новый клиент»: заведите **тестового клиента со своей второй почтой**. Затем «Объекты» → «Новый объект» с этим клиентом.
5. **С телефона**: откройте объект → «Расход» → сумма, описание, дата → «Добавить фото» (сфотографируйте любой чек) → «Сохранить». У записи появится значок чека, фото открывается.
6. «Скачать PDF» → «Отчёт с фото чеков»: в PDF есть логотип, таблицы и фото. Переключите язык на «Қаз» и скачайте ещё раз: казахские буквы (ә ғ қ ң ө ұ ү һ і) должны отображаться.
7. **Письмо**: через ~10 минут после последнего изменения (`NOTIFY_DELAY_MINUTES`) на тестовую почту придёт сводка. Проверьте и папку «Спам». Ошибки отправки видны в журнале:
   ```bash
   sudo journalctl -u baspana --since "30 min ago" | grep уведомления
   ```
   Если SMTP не настроен, письмо лежит в `/opt/baspana/data/outbox/`.
8. Отправьте тестовому клиенту ссылку-приглашение, откройте её в другом браузере или в режиме инкогнито и войдите вторым аккаунтом Google. Клиент должен видеть только свой объект, без кнопок правки, с отметками «Новое».
9. Удалите тестовый объект и тестового клиента.

---

## 13. Резервные копии

Каждую ночь делается копия базы и фото чеков в `/var/backups/baspana`. Копии хранятся 14 дней.

Скрипт копирования (вставьте блок целиком):

```bash
sudo tee /usr/local/bin/baspana-backup > /dev/null <<'EOF'
#!/bin/bash
# Резервная копия кабинета Baspana: база SQLite и фото чеков. Хранит 14 дней.
set -euo pipefail
umask 027

DATA=/opt/baspana/data
DEST=/var/backups/baspana
DAY=$(date +%F)

mkdir -p "$DEST"
chgrp sudo "$DEST"
chmod 750 "$DEST"

# Копия базы на ходу: кабинет останавливать не нужно
sqlite3 "$DATA/app.db" ".backup '$DEST/app-$DAY.db'"
# Фото чеков
tar -czf "$DEST/uploads-$DAY.tar.gz" -C "$DATA" uploads
# Читать копии могут пользователи группы sudo (чтобы скачать их по scp)
chgrp sudo "$DEST/app-$DAY.db" "$DEST/uploads-$DAY.tar.gz"

# Удалить копии старше 14 дней
find "$DEST" -type f \( -name 'app-*.db' -o -name 'uploads-*.tar.gz' \) -mtime +13 -delete

echo "$(date '+%F %T') готово: $DEST/app-$DAY.db, $DEST/uploads-$DAY.tar.gz"
EOF
sudo chmod 755 /usr/local/bin/baspana-backup
```

Расписание: каждый день в 03:30 по времени сервера.

```bash
echo '30 3 * * * root /usr/local/bin/baspana-backup >> /var/log/baspana-backup.log 2>&1' | sudo tee /etc/cron.d/baspana-backup
```

Запустите один раз вручную и проверьте:

```bash
sudo /usr/local/bin/baspana-backup
ls -l /var/backups/baspana
sudo sqlite3 /var/backups/baspana/app-$(date +%F).db "PRAGMA integrity_check;"
# ожидается: ok
```

`.env` в копию не входит. **Сохраните его содержимое отдельно** в надёжном месте, например в менеджере паролей: там ключи Google и пароль почты.

### Скачать копии на свой компьютер

Копии на самом сервере не помогут, если пропадёт сервер, поэтому время от времени скачивайте их (например, раз в неделю).

Windows (PowerShell):

```powershell
mkdir $HOME\Documents\baspana-backups -Force
scp "deploy@203.0.113.10:/var/backups/baspana/*" $HOME\Documents\baspana-backups\
```

macOS:

```bash
mkdir -p ~/baspana-backups
scp 'deploy@203.0.113.10:/var/backups/baspana/*' ~/baspana-backups/
```

### Восстановить из копии

Ниже `2026-12-18` — дата нужной копии (`ls /var/backups/baspana`). Текущие данные не удаляются, а откладываются в папку `data.old-…`.

```bash
sudo systemctl stop baspana
sudo mv /opt/baspana/data /opt/baspana/data.old-$(date +%F-%H%M)
sudo -u baspana mkdir /opt/baspana/data
sudo cp /var/backups/baspana/app-2026-12-18.db /opt/baspana/data/app.db
sudo tar -xzf /var/backups/baspana/uploads-2026-12-18.tar.gz -C /opt/baspana/data
sudo chown -R baspana:baspana /opt/baspana/data
sudo systemctl start baspana
```

Чтобы восстановить на **новом** сервере, пройдите шаги 0–12 (шаг 7 можно пропустить), загрузите два файла копии в `/tmp` командой `scp` с компьютера и выполните команды выше, подставив пути `/tmp/app-….db` и `/tmp/uploads-….tar.gz`.

---

## 14. Обновление на новую версию

1. На компьютере соберите и загрузите новый архив теми же командами, что в шаге 5.2.
2. На сервере:

```bash
# копия на всякий случай
sudo /usr/local/bin/baspana-backup
# распаковать поверх (data/ и .env не затрагиваются: их нет в архиве)
sudo -u baspana tar -xzf /tmp/baspana.tar.gz -C /opt/baspana
rm /tmp/baspana.tar.gz
# появились ли новые настройки в .env.example
diff <(grep -o '^[A-Z_]*=' /opt/baspana/.env.example | sort) <(sudo grep -o '^[A-Z_]*=' /opt/baspana/.env | sort)
# перезапуск и журнал
sudo systemctl restart baspana
sudo journalctl -u baspana -n 30 --no-pager
```

Как читать `diff`: строки со знаком `<` — переменные, которые появились в новой версии, но их нет в вашем `.env`. Прочитайте комментарий к ним в `.env.example` и при необходимости добавьте в `.env`. Строка `> NODE_ENV=` — это нормально. Миграции базы применяются сами при запуске.

Если проект установлен через git: `cd /opt/baspana && sudo -u baspana git pull && sudo systemctl restart baspana`.

**Обновления системы** — раз в месяц:

```bash
sudo apt update && sudo apt upgrade -y
sudo systemctl restart baspana
```

Node.js обновляется этой же командой (через репозиторий NodeSource). Важные обновления безопасности Ubuntu ставит сама. Если появился файл `/var/run/reboot-required`, перезагрузите сервер (`sudo reboot`): кабинет и nginx запустятся сами.

---

## 15. Если что-то не работает

Сначала всегда смотрите состояние и журнал:

```bash
sudo systemctl status baspana
sudo journalctl -u baspana -n 100 --no-pager
```

| Признак | Что проверить |
|---|---|
| **502 Bad Gateway** | Кабинет не запущен или упал. Посмотрите журнал: обычно там видна причина, например «Порт 3000 уже занят» или ошибка в `.env` — строка «Не удалось запустить кабинет: …» (неверный `PUBLIC_URL` или `ADMIN_EMAIL`). Исправьте `.env` и выполните `sudo systemctl restart baspana`. `PORT` в `.env` должен совпадать с портом в `proxy_pass` (шаг 9). Проверьте права: `sudo chown -R baspana:baspana /opt/baspana`. |
| Сайт совсем не открывается | `nslookup cabinet.example.kz` показывает IP сервера? `sudo ufw status` — открыт `Nginx Full`? Файрвол в панели провайдера? `sudo systemctl status nginx`. |
| Certbot: `DNS problem`, `NXDOMAIN` | Запись A ещё не дошла или в ней ошибка (шаг 1). Подождите и повторите. |
| Certbot: `Timeout during connect`, `Connection refused` | Закрыт порт 80: `sudo ufw allow 'Nginx Full'`, файрвол провайдера. Лишняя запись AAAA указывает не на сервер — удалите её. |
| Certbot: `too many failed authorizations` | Let's Encrypt временно ограничил попытки. Исправьте причину и подождите час. |
| Браузер: «Подключение не защищено» | Сайт открыт по IP или по другому имени. Открывайте ровно `https://cabinet.example.kz`. Если срок сертификата истёк: `sudo certbot renew`, затем проверьте таймер (шаг 10). |
| Google: `Ошибка 400: redirect_uri_mismatch` | В Google Console должен быть адрес **точно** `PUBLIC_URL` + `/auth/google/callback`: `https`, тот же домен, без `/` в конце. После правки подождите от 5 минут до нескольких часов. |
| Google: `403 access_denied`, «приложение тестируется» | Опубликуйте приложение: «Audience» → «Publish app» (README). |
| «Не удалось войти через Google» | Проверьте `GOOGLE_CLIENT_ID` и `GOOGLE_CLIENT_SECRET` (секрет мог быть удалён или заменён в Google Console). Время сервера должно быть точным: `timedatectl` → `System clock synchronized: yes`. Подробности в журнале: `sudo journalctl -u baspana \| grep 'вход'`. |
| «Этот аккаунт не привязан к кабинету» | Почта аккаунта Google не совпадает с почтой в карточке клиента. Исправьте почту в карточке или отправьте ссылку-приглашение. |
| «Время на вход истекло» при каждой попытке | Сайт открыт не по адресу из `PUBLIC_URL` (другой домен, `www`, `http`). Откройте ровно `PUBLIC_URL`. |
| При сохранении «Запрос отклонён» | В nginx нет строки `proxy_set_header Host $host;` (шаг 9). |
| Фото не загружается, ошибка 413 | В nginx нет `client_max_body_size 10m;` (шаг 9), затем `sudo nginx -t && sudo systemctl reload nginx`. |
| Письма не приходят | Подождите 10 минут после последнего изменения. У клиента указана почта и письма включены («Клиенты», колонка «Письма»)? `SMTP_HOST` задан? Если нет, письма лежат в `/opt/baspana/data/outbox/`. Ошибки: `sudo journalctl -u baspana \| grep уведомления`. |
| В журнале ошибка соединения с SMTP | Проверьте, не закрыт ли провайдером исходящий порт: `nc -vz -w 5 smtp.yandex.ru 465` (если команды `nc` нет: `sudo apt install -y netcat-openbsd`). Если нет ответа, попросите поддержку VPS открыть исходящие порты 465/587 или попробуйте `SMTP_PORT=587` и `SMTP_SECURE=0`. |
| В журнале ошибка авторизации SMTP | Нужен **пароль приложения**, а не обычный пароль ящика. `SMTP_USER` — полный адрес. |
| Письма попадают в спам | Настройте SPF, DKIM и DMARC у домена (README → «Почта»). Домен `MAIL_FROM` должен совпадать с доменом ящика. Проверьте письмо на https://www.mail-tester.com. |
| PDF: ошибка `pdf_font_missing` (503) | Не установлены шрифты: `sudo apt install -y fonts-dejavu-core`, проверьте `ls /usr/share/fonts/truetype/dejavu/`. Если в `.env` заданы `PDF_FONT_REGULAR` / `PDF_FONT_BOLD`, проверьте пути или очистите эти строки. Затем `sudo systemctl restart baspana`. |
| В PDF квадраты вместо казахских букв | В `PDF_FONT_REGULAR` указан шрифт без казахских букв. Очистите переменную: тогда будет использоваться DejaVu Sans. |
| Закончилось место | `df -h`, `sudo du -sh /opt/baspana/data/* /var/backups/baspana`. Сократить журналы: `sudo journalctl --vacuum-size=200M`. |
| Азина потеряла доступ | Повторите шаг 7: появится новая ссылка-приглашение. |

---

## Шпаргалка

```bash
sudo systemctl status baspana            # состояние
sudo systemctl restart baspana           # перезапуск (после изменения .env)
sudo journalctl -u baspana -f            # журнал в реальном времени (Ctrl+C — выход)
sudo nano /opt/baspana/.env              # настройки
sudo nginx -t && sudo systemctl reload nginx   # применить настройки nginx
sudo certbot renew --dry-run             # проверить продление сертификата
sudo /usr/local/bin/baspana-backup       # резервная копия сейчас
cd /opt/baspana && sudo -u baspana -H npm run admin -- --email azina@gmail.com --name "Азина"   # новая ссылка для Азины
```
