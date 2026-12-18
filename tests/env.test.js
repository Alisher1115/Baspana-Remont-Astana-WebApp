// Настройки из окружения: парсер .env, включение входа через Google, проверка PUBLIC_URL, настройки /privacy.
// Контракт: docs/SPEC.md (v2) §2.1 «Переменные окружения».
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SERVER_DIR } from './helpers.js';

const { loadDotEnv, providersFromEnv, privacyFromEnv, checkPublicUrl, resolvePublicUrl } = await import(
  pathToFileURL(path.join(SERVER_DIR, 'env.js')).href
);

describe('providersFromEnv: вход только через Google', () => {
  it('обе переменные Google → { google }, значения без пробелов; прежние APPLE_* игнорируются', () => {
    const providers = providersFromEnv({
      GOOGLE_CLIENT_ID: ' a ',
      GOOGLE_CLIENT_SECRET: 'b',
      APPLE_CLIENT_ID: 'x',
      APPLE_TEAM_ID: 'T',
      APPLE_KEY_ID: 'K',
      APPLE_PRIVATE_KEY_PATH: '/nope.p8',
    });
    assert.deepEqual(providers, { google: { clientId: 'a', clientSecret: 'b' } });
  });

  it('половина настроек или пустые значения → вход не включён', () => {
    assert.deepEqual(providersFromEnv({ GOOGLE_CLIENT_ID: 'a' }), {});
    assert.deepEqual(providersFromEnv({ GOOGLE_CLIENT_SECRET: 'b' }), {});
    assert.deepEqual(providersFromEnv({ GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: '   ' }), {});
    assert.deepEqual(providersFromEnv({ APPLE_CLIENT_ID: 'x', APPLE_PRIVATE_KEY_PATH: '/nope.p8' }), {});
    assert.deepEqual(providersFromEnv({}), {});
  });
});

describe('privacyFromEnv: оператор и почта для /privacy', () => {
  it('значения без пробелов по краям; пустые или не заданные → undefined (тогда значения по умолчанию)', () => {
    assert.deepEqual(privacyFromEnv({ PRIVACY_OPERATOR: ' ИП Азина ', PRIVACY_CONTACT_EMAIL: ' info@baspana.kz ' }), {
      operator: 'ИП Азина',
      contactEmail: 'info@baspana.kz',
    });
    assert.deepEqual(privacyFromEnv({ PRIVACY_OPERATOR: '   ', PRIVACY_CONTACT_EMAIL: '' }), { operator: undefined, contactEmail: undefined });
    assert.deepEqual(privacyFromEnv({}), { operator: undefined, contactEmail: undefined });
  });
});

describe('loadDotEnv: одно значение — одна строка', () => {
  /** Пишет .env во временную папку, читает его и возвращает значения ключей; process.env восстанавливается. */
  function load(t, text, keys, preset = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baspana-env-'));
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, text);
    const saved = new Map(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, preset);
    t.after(() => {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });
    assert.equal(loadDotEnv(file), true);
    return Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  }

  const K = (name) => `BASPANA_TEST_${name}`;

  it('BOM, комментарии, export, пробелы вокруг «=», комментарий после значения', (t) => {
    const keys = [K('A'), K('B'), K('C'), K('D'), K('E')];
    const text = [
      '﻿# комментарий',
      `${K('A')}=plain`,
      `export ${K('B')}=exported`,
      `  ${K('C')} =  spaced value  `,
      `${K('D')}=value # комментарий после значения`,
      `${K('E')}=a#b`,
      '',
      'не строка настроек',
    ].join('\r\n');
    assert.deepEqual(load(t, text, keys), {
      [K('A')]: 'plain',
      [K('B')]: 'exported',
      [K('C')]: 'spaced value',
      [K('D')]: 'value',
      [K('E')]: 'a#b',
    });
  });

  it("кавычки: в \"…\" работают \\n, \\t, \\\", \\\\; в '…' — всё как есть; # внутри кавычек — часть значения", (t) => {
    const keys = [K('DQ'), K('SQ'), K('HASH'), K('EMPTY')];
    const text = [
      `${K('DQ')}="a\\nb\\t\\"c\\" \\\\d"`,
      `${K('SQ')}='x\\ny "z"'`,
      `${K('HASH')}="pass # word" # комментарий`,
      `${K('EMPTY')}=`,
    ].join('\n');
    assert.deepEqual(load(t, text, keys), {
      [K('DQ')]: 'a\nb\t"c" \\d',
      [K('SQ')]: 'x\\ny "z"',
      [K('HASH')]: 'pass # word',
      [K('EMPTY')]: '',
    });
  });

  it('незакрытая кавычка не забирает следующую строку', (t) => {
    const keys = [K('OPEN'), K('NEXT')];
    const text = [`${K('OPEN')}="-----BEGIN PRIVATE KEY-----`, `${K('NEXT')}=next`, '-----END PRIVATE KEY-----"'].join('\n');
    assert.deepEqual(load(t, text, keys), { [K('OPEN')]: '-----BEGIN PRIVATE KEY-----', [K('NEXT')]: 'next' });
  });

  it('уже заданная переменная окружения не перезаписывается', (t) => {
    const keys = [K('SET'), K('NEW')];
    const values = load(t, `${K('SET')}=from-file\n${K('NEW')}=from-file`, keys, { [K('SET')]: 'from-env' });
    assert.deepEqual(values, { [K('SET')]: 'from-env', [K('NEW')]: 'from-file' });
  });

  it('файла нет → false, окружение не меняется', () => {
    const missing = path.join(os.tmpdir(), `baspana-env-missing-${process.pid}`, '.env');
    assert.equal(loadDotEnv(missing), false);
  });
});

describe('PUBLIC_URL', () => {
  it('resolvePublicUrl: без «/» в конце; по умолчанию http://localhost:PORT', () => {
    assert.equal(resolvePublicUrl({ PUBLIC_URL: ' https://cabinet.example.kz/// ' }), 'https://cabinet.example.kz');
    assert.equal(resolvePublicUrl({ PORT: '8080' }), 'http://localhost:8080');
    assert.equal(resolvePublicUrl({}), 'http://localhost:3000');
  });

  it('checkPublicUrl: годится адрес сайта по http(s) с доменом и портом', () => {
    for (const ok of [
      'https://cabinet.example.kz',
      'https://cabinet.example.kz:8443',
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
    ]) {
      assert.equal(checkPublicUrl(ok), null, ok);
    }
  });

  it('checkPublicUrl: без схемы, другая схема, путь, «?», «#», логин — ошибка с примером правильного адреса', () => {
    for (const bad of [
      'cabinet.example.kz',
      'localhost:3000',
      'ftp://cabinet.example.kz',
      'javascript:alert(1)',
      'https://',
      'https://cabinet.example.kz/cabinet',
      'https://cabinet.example.kz?x=1',
      'https://cabinet.example.kz?',
      'https://cabinet.example.kz#top',
      'https://user:secret@cabinet.example.kz',
    ]) {
      const error = checkPublicUrl(bad);
      assert.equal(typeof error, 'string', bad);
      assert.match(error, /PUBLIC_URL должен быть вида https:\/\/cabinet\.example\.kz/, bad);
      assert.ok(!error.includes('secret'), 'пароль из адреса не попадает в журнал');
    }
  });
});
