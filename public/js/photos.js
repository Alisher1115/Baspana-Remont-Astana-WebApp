// Сжатие фото чека перед загрузкой (SPEC §7): длинная сторона ≤ 1600 px, JPEG 0.82.
import { PHOTO_MAX_SIDE, PHOTO_QUALITY } from './config.js';

export class PhotoError extends Error {
  constructor() {
    super('photo_decode');
    this.name = 'PhotoError';
    this.code = 'photo_decode'; // → errors.photo_decode
  }
}

async function decodeWithBitmap(file) {
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  } catch {
    return null; // например, Safari без поддержки опций — пробуем <img>
  }
}

async function decodeWithImage(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
}

function canvasToBlob(canvas, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
  });
}

/**
 * file (File/Blob) → { blob: Blob image/jpeg, width, height }.
 * Не удалось декодировать (HEIC на компьютере и т. п.) → PhotoError.
 */
export async function compressPhoto(file, { maxSide = PHOTO_MAX_SIDE, quality = PHOTO_QUALITY } = {}) {
  const decoded = (await decodeWithBitmap(file)) || (await decodeWithImage(file));
  if (!decoded || !decoded.width || !decoded.height) {
    if (decoded) decoded.release();
    throw new PhotoError();
  }
  try {
    const scale = Math.min(1, maxSide / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new PhotoError();
    // У PNG бывает прозрачность — в JPEG она станет белой, а не чёрной.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, width, height);
    const blob = await canvasToBlob(canvas, quality);
    if (!blob || blob.size === 0) throw new PhotoError();
    return { blob, width, height };
  } catch (err) {
    if (err instanceof PhotoError) throw err;
    throw new PhotoError();
  } finally {
    decoded.release();
  }
}
