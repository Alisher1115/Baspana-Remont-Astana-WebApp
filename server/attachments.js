// Фото чеков (§7): разбор JPEG, хранение файлов в UPLOAD_DIR, удаление после COMMIT.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const PHOTO_LIMIT = 10;
export const FILE_NAME_RE = /^[0-9a-f]{32}\.jpg$/;

// Маркеры без поля длины: TEM, RST0–RST7, SOI, EOI.
const STANDALONE = new Set([0x01, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9]);
// SOF0 (baseline), SOF1 (extended), SOF2 (progressive).
const SOF = new Set([0xc0, 0xc1, 0xc2]);

/**
 * Размеры JPEG из маркера SOF0/SOF1/SOF2 → { width, height } или null
 * (нет сигнатуры FF D8 FF, нет SOF до SOS/EOI, битая структура, нулевые размеры).
 */
export function parseJpeg(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    // Заполняющие байты 0xFF перед маркером.
    while (i < buf.length && buf[i] === 0xff) i += 1;
    if (i >= buf.length) return null;
    const marker = buf[i];
    i += 1;
    if (STANDALONE.has(marker)) {
      if (marker === 0xd9) return null; // EOI без SOF
      continue;
    }
    if (i + 2 > buf.length) return null;
    const length = buf.readUInt16BE(i);
    if (length < 2 || i + length > buf.length) return null;
    if (SOF.has(marker)) {
      if (length < 8) return null;
      const height = buf.readUInt16BE(i + 3);
      const width = buf.readUInt16BE(i + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (marker === 0xda) return null; // SOS: начались данные, SOF так и не встретился
    i += length;
  }
  return null;
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Случайное имя файла: 32 hex + .jpg (никогда из ввода). */
export function randomFileName() {
  return `${crypto.randomBytes(16).toString('hex')}.jpg`;
}

/** Абсолютный путь к файлу фото; имя проверяется по шаблону, чтобы не выйти из папки. */
export function attachmentPath(uploadDir, fileName) {
  if (!FILE_NAME_RE.test(String(fileName))) throw new Error(`Недопустимое имя файла фото: ${fileName}`);
  return path.join(uploadDir, fileName);
}

/**
 * Пишет фото во временный файл и переименовывает в итоговое случайное имя.
 * → fileName. Ошибка записи — исключение, временный файл удаляется.
 */
export async function writeAttachmentFile(uploadDir, buf) {
  ensureDir(uploadDir);
  const fileName = randomFileName();
  const finalPath = attachmentPath(uploadDir, fileName);
  const tmpPath = path.join(uploadDir, `.${fileName}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    await fs.promises.writeFile(tmpPath, buf, { flag: 'wx' });
    await fs.promises.rename(tmpPath, finalPath);
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  return fileName;
}

/** Синхронная копия файла под случайным именем (для демо-данных). → fileName */
export function copyIntoUploads(uploadDir, sourcePath) {
  ensureDir(uploadDir);
  const fileName = randomFileName();
  const tmpPath = path.join(uploadDir, `.${fileName}.tmp`);
  fs.copyFileSync(sourcePath, tmpPath);
  fs.renameSync(tmpPath, attachmentPath(uploadDir, fileName));
  return fileName;
}

/**
 * Удаляет файлы фото (после COMMIT). Никогда не отклоняется: ошибки — только в лог,
 * отсутствующий файл — не ошибка. Обработчики ждут завершения, чтобы к ответу файлов уже не было.
 */
export async function removeAttachmentFiles(uploadDir, fileNames, logger = console) {
  await Promise.all(
    fileNames.map(async (name) => {
      try {
        await fs.promises.rm(attachmentPath(uploadDir, name), { force: true });
      } catch (err) {
        logger.error(`[фото] не удалось удалить ${name}: ${err.code || err.message}`);
      }
    }),
  );
}

/** Attachment = { id, entryId, size, width, height, url, createdAt } */
export function attachmentJson(row) {
  return {
    id: Number(row.id),
    entryId: Number(row.entry_id),
    size: Number(row.size),
    width: Number(row.width),
    height: Number(row.height),
    url: `/api/attachments/${Number(row.id)}`,
    createdAt: row.created_at,
  };
}

/** Фото записей: Map<entryId, row[]> (по id). */
export function attachmentsByEntry(db, entryIds) {
  const map = new Map();
  if (!entryIds.length) return map;
  const rows = [];
  // Порциями, чтобы не упереться в лимит параметров SQLite.
  for (let i = 0; i < entryIds.length; i += 500) {
    const part = entryIds.slice(i, i + 500);
    rows.push(
      ...db
        .prepare(`SELECT * FROM attachments WHERE entry_id IN (${part.map(() => '?').join(',')}) ORDER BY id`)
        .all(...part),
    );
  }
  for (const row of rows) {
    const key = Number(row.entry_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

/** Имена файлов всех фото записи / объекта — чтобы удалить их после COMMIT. */
export function fileNamesForEntry(db, entryId) {
  return db.prepare('SELECT file_name FROM attachments WHERE entry_id = ?').all(entryId).map((r) => r.file_name);
}

export function fileNamesForObject(db, objectId) {
  return db
    .prepare('SELECT a.file_name FROM attachments a JOIN entries e ON e.id = a.entry_id WHERE e.object_id = ?')
    .all(objectId)
    .map((r) => r.file_name);
}
