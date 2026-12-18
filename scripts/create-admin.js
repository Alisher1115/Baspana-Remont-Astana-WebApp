// npm run admin -- --email azina@gmail.com --name "Азина"
// Создаёт владельца (или делает владельцем пользователя с этой почтой) и печатает ссылку-приглашение (§5.5).
import { parseArgs } from 'node:util';
import { openDb } from '../server/db.js';
import { upsertAdmin } from '../server/auth/admin.js';
import { loadDotEnv, resolveDbPath, resolvePublicUrl } from '../server/env.js';

const USAGE = 'Использование: npm run admin -- --email azina@gmail.com --name "Азина"';

let args;
try {
  ({ values: args } = parseArgs({
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
    allowPositionals: false,
  }));
} catch (err) {
  console.error(`${err.message}\n${USAGE}`);
  process.exit(1);
}

if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
if (!args.email) {
  console.error(`Укажите почту владельца (--email).\n${USAGE}`);
  process.exit(1);
}

loadDotEnv();
const dbPath = resolveDbPath(process.env.DB_PATH);
const publicUrl = resolvePublicUrl(process.env);
const db = openDb(dbPath);

try {
  const { user, invite, created } = upsertAdmin(db, publicUrl, { email: args.email, name: args.name });
  console.log(`${created ? 'Создан' : 'Обновлён'} владелец: ${user.name} <${user.email}>`);
  console.log(`База данных: ${dbPath}`);
  console.log('');
  console.log('Войти можно через Google с этой почтой.');
  console.log('Если аккаунт Google на другой почте — откройте ссылку-приглашение');
  console.log('(действует 14 дней, срабатывает один раз):');
  console.log(`  ${invite.url}`);
} catch (err) {
  console.error(`Не удалось создать владельца: ${err.message}${err.field ? ` (поле ${err.field})` : ''}`);
  process.exitCode = 1;
} finally {
  db.close();
}
