// Разбор JPEG для встраивания как есть (DCTDecode): размеры и число компонент из маркера SOF (§9).

/**
 * Возвращает { width, height, components, bitsPerComponent, adobe } или бросает Error.
 * adobe — есть маркер APP14 «Adobe» (для CMYK означает инвертированные значения).
 */
export function readJpegInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    throw new Error('не JPEG');
  }
  let adobe = false;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) throw new Error('повреждённый JPEG: ожидался маркер');
    let marker = buf[i + 1];
    // заполняющие 0xFF
    while (marker === 0xff && i + 2 < buf.length) {
      i++;
      marker = buf[i + 1];
    }
    i += 2;
    // маркеры без длины
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS до SOF — размеров нет
    if (i + 2 > buf.length) break;
    const len = buf.readUInt16BE(i);
    if (len < 2 || i + len > buf.length) throw new Error('повреждённый JPEG: длина сегмента');
    if (marker === 0xee && len >= 7 && buf.toString('latin1', i + 2, i + 7) === 'Adobe') adobe = true;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (len < 8) throw new Error('повреждённый JPEG: короткий SOF');
      const bitsPerComponent = buf[i + 2];
      const height = buf.readUInt16BE(i + 3);
      const width = buf.readUInt16BE(i + 5);
      const components = buf[i + 7];
      if (!width || !height) throw new Error('JPEG без размеров');
      if (![1, 3, 4].includes(components)) throw new Error(`JPEG: ${components} компонент не поддерживается`);
      // APP14 «Adobe» по стандарту стоит до SOF, поэтому adobe к этому моменту уже известен.
      return { width, height, components, bitsPerComponent, adobe };
    }
    i += len;
  }
  throw new Error('в JPEG не найден маркер SOF');
}

/** Словарь XObject для JPEG (данные потока — сам файл без изменений). */
export function jpegColorSpace(info) {
  if (info.components === 1) return 'DeviceGray';
  if (info.components === 4) return 'DeviceCMYK';
  return 'DeviceRGB';
}
