// Схлопывание событий в строки письма (§8.2).
//   создана (+ изменена, + фото)     → «новая» с итоговыми данными;
//   создана и удалена                 → ничего;
//   изменена несколько раз            → «было (первое before) → стало (последнее)»;
//   изменена и удалена                → «удалена»;
//   только фото к старой записи       → «добавлены фото».
// id записей в SQLite могут переиспользоваться после удаления последней строки,
// поэтому события одной записи обрабатываются по порядку: «создана» после «удалена»
// начинает новую группу.

function parsePayload(event) {
  try {
    const data = JSON.parse(event.payload);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function sameSnapshot(a, b) {
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    Number(a.amount) === Number(b.amount) &&
    a.date === b.date &&
    a.description === b.description &&
    (Number(a.photos) || 0) === (Number(b.photos) || 0)
  );
}

function finalize(group) {
  const { first, entry, before, deleted, photosAdded } = group;
  if (!entry) return null;
  if (first === 'created') return deleted ? null : { type: 'created', entry };
  if (first === 'deleted') return { type: 'deleted', entry };
  if (deleted) return { type: 'deleted', entry: before || entry };
  if (first === 'updated') {
    if (sameSnapshot(before, entry)) return null;
    return { type: 'updated', before, entry };
  }
  // first === 'photos'
  return photosAdded > 0 ? { type: 'photos', entry, photos: photosAdded } : null;
}

/**
 * events — строки notification_events (по возрастанию id).
 * → [{ objectId, changes: [...] }] в порядке первого события; объекты без изменений опущены.
 */
export function collapseEvents(events) {
  const byObject = new Map(); // objectId → { firstId, groups: [] }
  const open = new Map(); // `${objectId}:${entryId}` → открытая группа

  for (const event of [...events].sort((a, b) => Number(a.id) - Number(b.id))) {
    const objectId = Number(event.object_id);
    const key = `${objectId}:${event.entry_id}`;
    const payload = parsePayload(event);
    if (!byObject.has(objectId)) byObject.set(objectId, { firstId: Number(event.id), groups: [] });
    const bucket = byObject.get(objectId);
    let group = open.get(key);

    const startGroup = (first) => {
      group = { first, entry: null, before: null, deleted: false, photosAdded: 0, firstId: Number(event.id) };
      bucket.groups.push(group);
      open.set(key, group);
      return group;
    };

    switch (event.type) {
      case 'entry_created':
        startGroup('created').entry = payload.entry || null;
        break;
      case 'entry_updated':
        if (!group || group.deleted) {
          startGroup('updated');
          group.before = payload.before || null;
        } else if (group.first === 'photos') {
          group.first = 'updated';
          group.before = payload.before || null;
        }
        group.entry = payload.entry || group.entry;
        break;
      case 'photo_added':
        if (!group || group.deleted) startGroup('photos');
        group.photosAdded += Number(payload.photos) || 1;
        group.entry = payload.entry || group.entry;
        break;
      case 'entry_deleted':
        if (!group || group.deleted) startGroup('deleted');
        group.deleted = true;
        group.entry = payload.entry || group.entry;
        break;
      default:
        break;
    }
  }

  const result = [];
  for (const [objectId, bucket] of [...byObject].sort((a, b) => a[1].firstId - b[1].firstId)) {
    const changes = bucket.groups
      .sort((a, b) => a.firstId - b.firstId)
      .map(finalize)
      .filter(Boolean);
    if (changes.length) result.push({ objectId, changes });
  }
  return result;
}
