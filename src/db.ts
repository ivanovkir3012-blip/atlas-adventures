export type Cat = 'Охота' | 'Рыбалка' | 'Кемпинг' | 'Путешествия';

export type TimelineEntry = {
  id: string;
  time?: string;
  title: string;
  description?: string;
};

export type SavedPlace = { id: string; title: string; type: 'Избранное место' | 'Стоянка' | 'Рыбалка' | 'Наблюдение' | 'Другое'; category: Cat; lat: number; lng: number; description: string; createdAt: string; updatedAt: string };

export type JournalPhoto = { id: string; name: string; mimeType: string; size: number; blob: Blob };
export type JournalEntry = { id: string; title: string; type: 'Наблюдения' | 'Заметки' | 'События'; date: string; place: string; description: string; photos: JournalPhoto[]; coverPhotoId?: string; createdAt: string; updatedAt: string };

export type MediaItem = {
  id: string;
  outingId: string;
  name: string;
  type: 'image' | 'video';
  mimeType: string;
  size: number;
  createdAt: string;
  /** Blob stays local until the cloud-media stage is implemented. */
  blob?: Blob;
  remoteKey?: string;
  uploadState: 'local' | 'queued' | 'uploading' | 'synced' | 'failed';
};

export type Outing = {
  id: string;
  title: string;
  category: Cat;
  date: string;
  time?: string;
  place: string;
  coordinates?: { lat: number; lng: number };
  participants: string[];
  weather?: string;
  timeline: TimelineEntry[];
  note: string;
  impressions?: string;
  conclusion?: string;
  coverMediaId?: string;
  mediaIds: string[];
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  /** Category-specific values; kept flexible while forms are being built. */
  details: Record<string, string | number | boolean | string[]>;
};

const DB = 'atlas-db';
const VERSION = 5;
const OUTINGS = 'outings';
const MEDIA = 'media';
const SETTINGS = 'settings';
const JOURNAL = 'journal';
const PLACES = 'savedPlaces';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(OUTINGS)) {
        database.createObjectStore(OUTINGS, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(MEDIA)) {
        const media = database.createObjectStore(MEDIA, { keyPath: 'id' });
        media.createIndex('outingId', 'outingId', { unique: false });
      }
      if (!database.objectStoreNames.contains(SETTINGS)) {
        database.createObjectStore(SETTINGS, { keyPath: 'key' });
      }
      if (!database.objectStoreNames.contains(JOURNAL)) {
        database.createObjectStore(JOURNAL, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(PLACES)) {
        database.createObjectStore(PLACES, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Закрой другие вкладки приложения и повтори попытку.'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error('Операция отменена.'));
  });
}

/** Adds defaults to records created by MVP 0.1 without discarding their existing fields. */
function normalizeOuting(value: Partial<Outing> & Pick<Outing, 'id' | 'title' | 'category' | 'date' | 'place' | 'note'>): Outing {
  const now = new Date().toISOString();
  return {
    ...value,
    participants: value.participants ?? [],
    timeline: value.timeline ?? [],
    mediaIds: value.mediaIds ?? [],
    favorite: value.favorite ?? false,
    createdAt: value.createdAt ?? now,
    updatedAt: value.updatedAt ?? now,
    details: value.details ?? {},
  };
}

export async function all(includeDeleted = false): Promise<Outing[]> {
  const database = await openDb();
  try {
    const tx = database.transaction(OUTINGS, 'readonly');
    const done = transactionDone(tx);
    const rows = await requestResult(tx.objectStore(OUTINGS).getAll()) as Outing[];
    await done;
    return rows
      .map(row => normalizeOuting(row))
      .filter(row => includeDeleted || !row.deletedAt)
      .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));
  } finally {
    database.close();
  }
}

export async function getOuting(id: string): Promise<Outing | undefined> {
  const database = await openDb();
  try {
    const tx = database.transaction(OUTINGS, 'readonly');
    const done = transactionDone(tx);
    const row = await requestResult(tx.objectStore(OUTINGS).get(id)) as Outing | undefined;
    await done;
    return row ? normalizeOuting(row) : undefined;
  } finally {
    database.close();
  }
}

export async function put(value: Outing | (Pick<Outing, 'id' | 'title' | 'category' | 'date' | 'place' | 'note'> & Partial<Outing>)): Promise<void> {
  const database = await openDb();
  const tx = database.transaction(OUTINGS, 'readwrite');
  const store = tx.objectStore(OUTINGS);
  const done = transactionDone(tx);
  const request = store.get(value.id);
  request.onsuccess = () => {
    const previous = request.result as Outing | undefined;
    const now = new Date().toISOString();
    const row = normalizeOuting({
      ...previous,
      ...value,
      createdAt: previous?.createdAt ?? value.createdAt ?? now,
      updatedAt: now,
    } as Outing);
    store.put(row);
  };
  request.onerror = () => {
    try { tx.abort(); } catch { /* transaction already finished */ }
  };
  try {
    await done;
  } finally {
    database.close();
  }
}

export async function softDelete(id: string): Promise<void> {
  const row = await getOuting(id);
  if (!row) return;
  row.deletedAt = new Date().toISOString();
  await put(row);
}

export async function restore(id: string): Promise<void> {
  const row = await getOuting(id);
  if (!row) return;
  delete row.deletedAt;
  await put(row);
}

export async function purgeExpiredTrash(now = Date.now()): Promise<number> {
  const database = await openDb();
  try {
    const tx = database.transaction([OUTINGS, MEDIA], 'readwrite');
    const done = transactionDone(tx);
    const outingStore = tx.objectStore(OUTINGS);
    const mediaStore = tx.objectStore(MEDIA);
    const expiredIds = new Set<string>();
    const cutoff = 30 * 24 * 60 * 60 * 1000;

    // Re-check deletion status and age inside the write transaction, so a
    // concurrently restored outing is not removed based on a stale snapshot.
    const outingCursor = outingStore.openCursor();
    outingCursor.onsuccess = () => {
      const cursor = outingCursor.result;
      if (!cursor) {
        const mediaCursor = mediaStore.openCursor();
        mediaCursor.onsuccess = () => {
          const media = mediaCursor.result;
          if (!media) return;
          const item = media.value as MediaItem;
          if (expiredIds.has(item.outingId)) media.delete();
          media.continue();
        };
        mediaCursor.onerror = () => { try { tx.abort(); } catch { /* finished */ } };
        return;
      }
      const row = normalizeOuting(cursor.value as Outing);
      const deletedAt = row.deletedAt ? Date.parse(row.deletedAt) : NaN;
      if (row.deletedAt && Number.isFinite(deletedAt) && now - deletedAt >= cutoff) {
        expiredIds.add(row.id);
        cursor.delete();
      }
      cursor.continue();
    };
    outingCursor.onerror = () => { try { tx.abort(); } catch { /* finished */ } };

    await done;
    return expiredIds.size;
  } finally {
    database.close();
  }
}

export async function del(id: string): Promise<void> {
  // Compatibility alias: deletion now moves the outing to the 30-day trash.
  await softDelete(id);
}

export async function saveMedia(item: MediaItem): Promise<void> {
  const database = await openDb();
  try {
    const tx = database.transaction(MEDIA, 'readwrite');
    tx.objectStore(MEDIA).put(item);
    await transactionDone(tx);
  } finally { database.close(); }
}

export async function deleteMedia(id: string): Promise<void> {
  const database = await openDb();
  try {
    const tx = database.transaction(MEDIA, 'readwrite');
    tx.objectStore(MEDIA).delete(id);
    await transactionDone(tx);
  } finally { database.close(); }
}


/** Atomically updates an outing's references and removes the associated media blob. */
export async function removeOutingMediaAtomic(row: Outing, mediaId: string): Promise<void> {
  const database = await openDb();
  try {
    const tx = database.transaction([OUTINGS, MEDIA], 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore(OUTINGS).put(normalizeOuting(row));
    tx.objectStore(MEDIA).delete(mediaId);
    await done;
  } finally { database.close(); }
}

export async function getMediaForOuting(outingId: string): Promise<MediaItem[]> {
  const database = await openDb();
  try {
    const tx = database.transaction(MEDIA, 'readonly');
    const done = transactionDone(tx);
    const rows = await requestResult(tx.objectStore(MEDIA).index('outingId').getAll(outingId)) as MediaItem[];
    await done;
    return rows;
  } finally { database.close(); }
}


export async function allJournal(): Promise<JournalEntry[]> {
  const database = await openDb();
  try {
    const tx = database.transaction(JOURNAL, 'readonly');
    const done = transactionDone(tx);
    const rows = await requestResult(tx.objectStore(JOURNAL).getAll()) as JournalEntry[];
    await done;
    return rows.sort((a,b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));
  } finally { database.close(); }
}
export async function putJournal(value: JournalEntry): Promise<void> {
  const database = await openDb();
  try {
    const tx = database.transaction(JOURNAL, 'readwrite');
    tx.objectStore(JOURNAL).put(value);
    await transactionDone(tx);
  } finally { database.close(); }
}
export async function deleteJournal(id: string): Promise<void> {
  const database = await openDb();
  try {
    const tx = database.transaction(JOURNAL, 'readwrite');
    tx.objectStore(JOURNAL).delete(id);
    await transactionDone(tx);
  } finally { database.close(); }
}


export async function allSavedPlaces(): Promise<SavedPlace[]> {
  const database = await openDb();
  try {
    const tx = database.transaction(PLACES, 'readonly');
    const done = transactionDone(tx);
    const rows = await requestResult(tx.objectStore(PLACES).getAll()) as SavedPlace[];
    await done;
    return rows.sort((a,b) => a.title.localeCompare(b.title, 'ru'));
  } finally { database.close(); }
}
export async function putSavedPlace(value: SavedPlace): Promise<void> {
  const database = await openDb();
  try {
    const tx = database.transaction(PLACES, 'readwrite');
    tx.objectStore(PLACES).put(value);
    await transactionDone(tx);
  } finally { database.close(); }
}
export async function deleteSavedPlace(id: string): Promise<void> {
  const database = await openDb();
  try {
    const tx = database.transaction(PLACES, 'readwrite');
    tx.objectStore(PLACES).delete(id);
    await transactionDone(tx);
  } finally { database.close(); }
}


export type StorageSummary = { photoCount: number; videoCount: number; journalPhotoCount: number; mediaBytes: number; journalPhotoBytes: number; outingCount: number; deletedOutingCount: number; journalCount: number; savedPlaceCount: number };

/** Reads local media metadata and Blob sizes without changing or deleting user data. */
export async function getStorageSummary(): Promise<StorageSummary> {
  const database = await openDb();
  try {
    const tx = database.transaction([OUTINGS, MEDIA, JOURNAL, PLACES], 'readonly');
    const [outings, media, journal, places] = await Promise.all([
      requestResult(tx.objectStore(OUTINGS).getAll()) as Promise<Outing[]>,
      requestResult(tx.objectStore(MEDIA).getAll()) as Promise<MediaItem[]>,
      requestResult(tx.objectStore(JOURNAL).getAll()) as Promise<JournalEntry[]>,
      requestResult(tx.objectStore(PLACES).count()),
    ]);
    await transactionDone(tx);
    const journalPhotos = journal.flatMap(entry => entry.photos || []);
    return {
      photoCount: media.filter(item => item.type === 'image').length,
      videoCount: media.filter(item => item.type === 'video').length,
      journalPhotoCount: journalPhotos.length,
      mediaBytes: media.reduce((sum, item) => sum + (item.blob?.size ?? item.size ?? 0), 0),
      journalPhotoBytes: journalPhotos.reduce((sum, photo) => sum + (photo.blob?.size ?? photo.size ?? 0), 0),
      outingCount: outings.filter(item => !item.deletedAt).length,
      deletedOutingCount: outings.filter(item => !!item.deletedAt).length,
      journalCount: journal.length,
      savedPlaceCount: places,
    };
  } finally { database.close(); }
}

/** Full portable backup: every IndexedDB store and every local Blob is included. */
const BACKUP_STORES = [OUTINGS, MEDIA, SETTINGS, JOURNAL, PLACES] as const;
const BACKUP_FORMAT = 'atlas-adventures-backup';
const BACKUP_VERSION = 5;

async function sha256Hex(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('Проверка целостности недоступна в этом браузере. Открой Атлас через защищённое соединение.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function encodeBackupValue(value: any): Promise<any> {
  if (value instanceof Blob) {
    const bytes = new Uint8Array(await value.arrayBuffer());
    const chunks: string[] = [];
    const hashes: string[] = [];
    const chunkSize = 24 * 1024;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
      // Faster conversion for mobile browsers with large backup media.
      let binary = '';
      for (let i = 0; i < slice.length; i++) binary += String.fromCharCode(slice[i]);
      const encoded = btoa(binary);
      chunks.push(encoded);
      hashes.push(await sha256Hex(encoded));
    }
    return { __atlasBlob: true, mimeType: value.type, chunks, chunkHashes: hashes };
  }
  if (Array.isArray(value)) return Promise.all(value.map(encodeBackupValue));
  if (value && typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) result[key] = await encodeBackupValue(item);
    return result;
  }
  return value;
}

function backupManifestValue(value: any): any {
  if (value && typeof value === 'object' && value.__atlasBlob === true) {
    return { __atlasBlob: true, mimeType: value.mimeType, chunkHashes: value.chunkHashes };
  }
  if (Array.isArray(value)) return value.map(backupManifestValue);
  if (value && typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) result[key] = backupManifestValue(item);
    return result;
  }
  return value;
}

async function verifyEncodedBackupBlobs(value: any): Promise<void> {
  if (value && typeof value === 'object' && value.__atlasBlob === true) {
    if (Array.isArray(value.chunks) && Array.isArray(value.chunkHashes) && value.chunks.length === value.chunkHashes.length) {
      for (let i = 0; i < value.chunks.length; i++) {
        if (typeof value.chunks[i] !== 'string' || await sha256Hex(value.chunks[i]) !== value.chunkHashes[i]) {
          throw new Error('Проверка медиафайла резервной копии не пройдена. Файл повреждён; данные не восстановлены.');
        }
      }
      return;
    }
    if (typeof value.data === 'string' && typeof value.blobHash === 'string' && await sha256Hex(value.data) === value.blobHash) return; // legacy v4
    throw new Error('Некорректное медиа в резервной копии. Данные не восстановлены.');
  }
  if (Array.isArray(value)) { for (const item of value) await verifyEncodedBackupBlobs(item); return; }
  if (value && typeof value === 'object') { for (const item of Object.values(value)) await verifyEncodedBackupBlobs(item); }
}

function decodeBackupValue(value: any): any {
  if (value && typeof value === 'object' && value.__atlasBlob === true) {
    const blobs: BlobPart[] = [];
    if (Array.isArray(value.chunks)) {
      for (const chunk of value.chunks) {
        const binary = atob(chunk);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        blobs.push(bytes);
      }
    } else if (typeof value.data === 'string') { // legacy v4
      const binary = atob(value.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      blobs.push(bytes);
    }
    return new Blob(blobs, { type: String(value.mimeType || 'application/octet-stream') });
  }
  if (Array.isArray(value)) return value.map(decodeBackupValue);
  if (value && typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) result[key] = decodeBackupValue(item);
    return result;
  }
  return value;
}

export async function createFullBackup(): Promise<Blob> {
  const database = await openDb();
  try {
    const tx = database.transaction([...BACKUP_STORES], 'readonly');
    const done = transactionDone(tx);
    const snapshots = await Promise.all(BACKUP_STORES.map(async name => {
      const rows = await requestResult(tx.objectStore(name).getAll());
      return [name, await encodeBackupValue(rows)] as const;
    }));
    await done;
    const payload = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      databaseVersion: VERSION,
      createdAt: new Date().toISOString(),
      stores: Object.fromEntries(snapshots),
    };
    const checksum = await sha256Hex(JSON.stringify(backupManifestValue(payload)));
    // Serialize the large payload into Blob parts record-by-record to avoid one huge JSON string.
    const parts: BlobPart[] = ['{"format":', JSON.stringify(payload.format), ',"version":5,"databaseVersion":', String(payload.databaseVersion), ',"createdAt":', JSON.stringify(payload.createdAt), ',"stores":{'];
    const storeNames = BACKUP_STORES;
    for (let si = 0; si < storeNames.length; si++) {
      const name = storeNames[si];
      if (si) parts.push(',');
      parts.push(JSON.stringify(name), ':[');
      const rows = payload.stores[name];
      for (let ri = 0; ri < rows.length; ri++) {
        if (ri) parts.push(',');
        parts.push(JSON.stringify(rows[ri]));
      }
      parts.push(']');
    }
    parts.push('},"checksum":', JSON.stringify(checksum), '}');
    return new Blob(parts, { type: 'application/json' });
  } finally {
    database.close();
  }
}

export async function restoreFullBackup(file: File): Promise<{ createdAt: string; counts: Record<string, number> }> {
  if (file.size > 1024 * 1024 * 1024) throw new Error('Файл резервной копии слишком большой (максимум 1 ГБ).');
  let parsed: any;
  const rawText = await file.text();
  try { parsed = JSON.parse(rawText); }
  catch (error) {
    throw new Error('Файл резервной копии не является полным JSON (файл повреждён или скачан не полностью). Исходные данные приложения не изменены.');
  }
  if (!parsed || parsed.format !== BACKUP_FORMAT || ![1, 2, 3, 4, BACKUP_VERSION].includes(parsed.version) || !parsed.stores) {
    throw new Error('Файл не распознан как резервная копия Атласа приключений.');
  }
  if (parsed.version >= 2) {
    const { checksum, ...payload } = parsed;
    const canonicalPayload = parsed.version >= 5 ? backupManifestValue(payload) : payload;
    if (typeof checksum !== 'string' || await sha256Hex(JSON.stringify(canonicalPayload)) !== checksum) {
      throw new Error('Проверка целостности не пройдена. Файл повреждён или был изменён; данные не восстановлены.');
    }
  }
  if (parsed.version >= 5) await verifyEncodedBackupBlobs(parsed.stores);
  for (const name of BACKUP_STORES) {
    if (!Array.isArray(parsed.stores[name])) throw new Error('В резервной копии отсутствуют данные раздела: ' + name);
  }
  const restored = Object.fromEntries(BACKUP_STORES.map(name => [name, parsed.stores[name].map(decodeBackupValue)]));
  // Preflight validation before opening a write transaction. Existing database remains untouched if validation fails.
  for (const name of BACKUP_STORES) {
    if (restored[name].some((row: any) => !row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id)) {
      throw new Error('Резервная копия содержит некорректные записи в разделе: ' + name);
    }
  }
  for (const item of restored[MEDIA] as MediaItem[]) {
    if (!item.outingId || !['image','video'].includes(item.type) || !(item.blob instanceof Blob)) {
      throw new Error('Резервная копия содержит некорректный медиафайл. Данные не восстановлены.');
    }
  }
  for (const entry of restored[JOURNAL] as JournalEntry[]) {
    if (!Array.isArray(entry.photos)) throw new Error('Некорректные фотографии журнала. Данные не восстановлены.');
    for (const photo of entry.photos) {
      if (!photo || typeof photo.id !== 'string' || !(photo.blob instanceof Blob)) {
        throw new Error('Резервная копия содержит некорректное фото журнала. Данные не восстановлены.');
      }
    }
  }
  const database = await openDb();
  try {
    const tx = database.transaction([...BACKUP_STORES], 'readwrite');
    for (const name of BACKUP_STORES) {
      const store = tx.objectStore(name);
      store.clear();
      for (const row of restored[name]) store.put(row);
    }
    await transactionDone(tx);
    return {
      createdAt: String(parsed.createdAt || ''),
      counts: Object.fromEntries(BACKUP_STORES.map(name => [name, restored[name].length])),
    };
  } finally {
    database.close();
  }
}
