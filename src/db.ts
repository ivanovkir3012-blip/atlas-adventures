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

/** Permanently remove all legacy soft-deleted outings and their media during upgrade. */
export async function purgeDeletedOutings(): Promise<number> {
  const database = await openDb();
  try {
    const tx = database.transaction([OUTINGS, MEDIA], 'readwrite');
    const done = transactionDone(tx);
    const outingStore = tx.objectStore(OUTINGS);
    const mediaStore = tx.objectStore(MEDIA);
    const deletedIds = new Set<string>();
    const cursorRequest = outingStore.openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) {
        const mediaCursor = mediaStore.openCursor();
        mediaCursor.onsuccess = () => {
          const itemCursor = mediaCursor.result;
          if (!itemCursor) return;
          const item = itemCursor.value as MediaItem;
          if (deletedIds.has(item.outingId)) itemCursor.delete();
          itemCursor.continue();
        };
        mediaCursor.onerror = () => { try { tx.abort(); } catch { /* finished */ } };
        return;
      }
      const row = cursor.value as Outing;
      if (row.deletedAt) {
        deletedIds.add(row.id);
        cursor.delete();
      }
      cursor.continue();
    };
    cursorRequest.onerror = () => { try { tx.abort(); } catch { /* finished */ } };
    await done;
    return deletedIds.size;
  } finally {
    database.close();
  }
}

/** Permanently delete an outing and all media files attached to it in one transaction. */
export async function del(id: string): Promise<void> {
  const database = await openDb();
  try {
    const tx = database.transaction([OUTINGS, MEDIA], 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore(OUTINGS).delete(id);
    const mediaStore = tx.objectStore(MEDIA);
    const cursorRequest = mediaStore.index('outingId').openCursor(IDBKeyRange.only(id));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
    cursorRequest.onerror = () => { try { tx.abort(); } catch { /* transaction already finished */ } };
    await done;
  } finally {
    database.close();
  }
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


export type StorageFile = { id: string; name: string; type: 'image' | 'video'; size: number; section: string; parentTitle: string; };
export type StorageSummary = { photoCount: number; videoCount: number; journalPhotoCount: number; photoBytes: number; videoBytes: number; mediaBytes: number; journalPhotoBytes: number; outingCount: number; deletedOutingCount: number; journalCount: number; savedPlaceCount: number; files: StorageFile[] };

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
    const activeOutings = outings.filter(item => !item.deletedAt);
    const outingTitles = new Map(activeOutings.map(item => [item.id, item.title || 'Выезд без названия']));
    const journalPhotos = journal.flatMap(entry => entry.photos || []);
    const files: StorageFile[] = [
      ...media.filter(item => outingTitles.has(item.outingId)).map(item => ({
        id: item.id, name: item.name || (item.type === 'video' ? 'Видео без названия' : 'Фото без названия'),
        type: item.type, size: item.blob?.size ?? item.size ?? 0,
        section: 'Выезды', parentTitle: outingTitles.get(item.outingId) || 'Выезд',
      })),
      ...journal.flatMap(entry => (entry.photos || []).map(photo => ({
        id: photo.id, name: photo.name || 'Фото без названия', type: 'image' as const,
        size: photo.blob?.size ?? photo.size ?? 0, section: 'Журнал',
        parentTitle: entry.title || 'Запись без названия',
      }))),
    ].sort((left, right) => right.size - left.size).slice(0, 15);
    return {
      photoCount: media.filter(item => item.type === 'image' && outingTitles.has(item.outingId)).length,
      videoCount: media.filter(item => item.type === 'video' && outingTitles.has(item.outingId)).length,
      journalPhotoCount: journalPhotos.length,
      photoBytes: media.filter(item => item.type === 'image' && outingTitles.has(item.outingId)).reduce((sum, item) => sum + (item.blob?.size ?? item.size ?? 0), 0),
      videoBytes: media.filter(item => item.type === 'video' && outingTitles.has(item.outingId)).reduce((sum, item) => sum + (item.blob?.size ?? item.size ?? 0), 0),
      mediaBytes: media.filter(item => outingTitles.has(item.outingId)).reduce((sum, item) => sum + (item.blob?.size ?? item.size ?? 0), 0),
      journalPhotoBytes: journalPhotos.reduce((sum, photo) => sum + (photo.blob?.size ?? photo.size ?? 0), 0),
      outingCount: activeOutings.length,
      deletedOutingCount: outings.filter(item => !!item.deletedAt).length,
      journalCount: journal.length,
      savedPlaceCount: places,
      files,
    };
  } finally { database.close(); }
}

/** Full portable backup: every IndexedDB store and every local Blob is included. */
const BACKUP_STORES = [OUTINGS, MEDIA, SETTINGS, JOURNAL, PLACES] as const;
const BACKUP_FORMAT = 'atlas-adventures-backup';
const BACKUP_VERSION = 7;
const BACKUP_CHUNK_BYTES = 24 * 1024;

async function sha256Hex(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('Проверка целостности недоступна в этом браузере. Открой Атлас через защищённое соединение.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Encode Blob data in small independently decodable Base64 chunks. Never create a giant binary string. */
async function encodeBackupValue(value: any): Promise<any> {
  if (value instanceof Blob) {
    const chunks: string[] = [];
    const chunkHashes: string[] = [];
    for (let offset = 0; offset < value.size; offset += BACKUP_CHUNK_BYTES) {
      const bytes = new Uint8Array(await value.slice(offset, offset + BACKUP_CHUNK_BYTES).arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const encoded = btoa(binary);
      chunks.push(encoded);
      chunkHashes.push(await sha256Hex(encoded));
    }
    return { __atlasBlob: true, mimeType: value.type, chunks, chunkHashes };
  }
  if (Array.isArray(value)) {
    const result = [];
    for (const item of value) result.push(await encodeBackupValue(item));
    return result;
  }
  if (value && typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) result[key] = await encodeBackupValue(item);
    return result;
  }
  return value;
}

/** Small checksum manifest: media bytes are represented by per-chunk hashes. */
function backupManifestValue(value: any): any {
  if (value && typeof value === 'object' && value.__atlasBlob === true) {
    if (Array.isArray(value.chunkHashes)) return { __atlasBlob: true, mimeType: value.mimeType, chunkHashes: value.chunkHashes };
    if (typeof value.blobHash === 'string') return { __atlasBlob: true, mimeType: value.mimeType, blobHash: value.blobHash };
  }
  if (Array.isArray(value)) return value.map(backupManifestValue);
  if (value && typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) result[key] = backupManifestValue(item);
    return result;
  }
  return value;
}

/** Serialize recursively into small Blob parts; JSON.stringify is only applied to individual values. */
function appendJsonParts(value: any, parts: BlobPart[]): void {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    parts.push('null');
    return;
  }
  if (value === null || typeof value !== 'object') {
    parts.push(JSON.stringify(value));
    return;
  }
  if (Array.isArray(value)) {
    parts.push('[');
    for (let i = 0; i < value.length; i++) {
      if (i) parts.push(',');
      appendJsonParts(value[i], parts);
    }
    parts.push(']');
    return;
  }
  parts.push('{');
  let first = true;
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
    if (!first) parts.push(',');
    first = false;
    parts.push(JSON.stringify(key), ':');
    appendJsonParts(item, parts);
  }
  parts.push('}');
}

/** Incremental JSON parser: avoids file.text()/JSON.parse on a potentially >1 GB backup. */
async function parseBackupJsonStream(file: File): Promise<any> {
  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let position = 0;
  let ended = false;

  async function fill(): Promise<void> {
    if (position < buffer.length || ended) return;
    while (position >= buffer.length && !ended) {
      const { value, done } = await reader.read();
      if (done) {
        const finalText = decoder.decode();
        buffer = finalText;
        position = 0;
        ended = true;
        return;
      }
      buffer = decoder.decode(value, { stream: true });
      position = 0;
      if (buffer.length) return;
    }
  }
  async function peek(): Promise<string> {
    await fill();
    return position < buffer.length ? buffer[position] : '';
  }
  async function take(): Promise<string> {
    const ch = await peek();
    if (ch) position++;
    return ch;
  }
  async function whitespace(): Promise<void> {
    while (true) {
      const ch = await peek();
      if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') position++;
      else return;
    }
  }
  async function stringValue(): Promise<string> {
    let token = '';
    if (await take() !== '"') throw new Error('Некорректная строка в резервной копии.');
    token = '"';
    let escaped = false;
    while (true) {
      const ch = await take();
      if (!ch) throw new Error('Файл резервной копии обрывается внутри строки.');
      token += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') break;
    }
    return JSON.parse(token);
  }
  async function value(): Promise<any> {
    await whitespace();
    const ch = await peek();
    if (ch === '"') return stringValue();
    if (ch === '{') {
      await take();
      const result: Record<string, any> = {};
      await whitespace();
      if (await peek() === '}') { await take(); return result; }
      while (true) {
        await whitespace();
        const key = await stringValue();
        await whitespace();
        if (await take() !== ':') throw new Error('Некорректный объект резервной копии.');
        result[key] = await value();
        await whitespace();
        const separator = await take();
        if (separator === '}') return result;
        if (separator !== ',') throw new Error('Некорректный объект резервной копии.');
      }
    }
    if (ch === '[') {
      await take();
      const result: any[] = [];
      await whitespace();
      if (await peek() === ']') { await take(); return result; }
      while (true) {
        result.push(await value());
        await whitespace();
        const separator = await take();
        if (separator === ']') return result;
        if (separator !== ',') throw new Error('Некорректный массив резервной копии.');
      }
    }
    let token = '';
    while (true) {
      const next = await peek();
      if (!next || next === ',' || next === ']' || next === '}' || next === ' ' || next === '\n' || next === '\r' || next === '\t') break;
      token += await take();
    }
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (token === 'null') return null;
    if (!token || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(token)) throw new Error('Некорректное значение в резервной копии.');
    return Number(token);
  }

  try {
    const parsed = await value();
    await whitespace();
    if (await peek()) throw new Error('В резервной копии обнаружены лишние данные после JSON.');
    return parsed;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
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
    if (typeof value.data === 'string' && typeof value.blobHash === 'string' && await sha256Hex(value.data) === value.blobHash) return;
    if (typeof value.data === 'string') return; // legacy v3
    throw new Error('Некорректное медиа в резервной копии. Данные не восстановлены.');
  }
  if (Array.isArray(value)) {
    for (const item of value) await verifyEncodedBackupBlobs(item);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) await verifyEncodedBackupBlobs(item);
  }
}

function decodeBackupValue(value: any): any {
  if (value && typeof value === 'object' && value.__atlasBlob === true) {
    if (Array.isArray(value.chunks)) {
      const parts: BlobPart[] = [];
      for (const chunk of value.chunks) {
        const binary = atob(chunk);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        parts.push(bytes);
      }
      const blob = new Blob(parts, { type: String(value.mimeType || 'application/octet-stream') });
      // Release the large Base64 strings as soon as their binary Blob is assembled.
      parts.length = 0;
      value.chunks.length = 0;
      if (Array.isArray(value.chunkHashes)) value.chunkHashes.length = 0;
      return blob;
    }
    if (typeof value.data === 'string') {
      const binary = atob(value.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: String(value.mimeType || 'application/octet-stream') });
    }
  }
  if (Array.isArray(value)) return value.map(decodeBackupValue);
  if (value && typeof value === 'object') {
    const result: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) result[key] = decodeBackupValue(item);
    return result;
  }
  return value;
}

/** Stream a complete backup directly to a user-selected file; never assemble a giant Blob/string. */
export async function createFullBackupToWritable(writable: FileSystemWritableFileStream): Promise<{ size: number; createdAt: string }> {
  const database = await openDb();
  let bytesWritten = 0;
  const encoder = new TextEncoder();
  const write = async (text: string) => {
    await writable.write(text);
    bytesWritten += encoder.encode(text).byteLength;
  };
  const createdAt = new Date().toISOString();
  const manifestStores: Record<string, any[]> = {};

  async function storeKeys(storeName: string): Promise<IDBValidKey[]> {
    const tx = database.transaction(storeName, 'readonly');
    const done = transactionDone(tx);
    const keys = await requestResult(tx.objectStore(storeName).getAllKeys());
    await done;
    return keys;
  }
  async function readOne(storeName: string, key: IDBValidKey): Promise<any> {
    const tx = database.transaction(storeName, 'readonly');
    const done = transactionDone(tx);
    const row = await requestResult(tx.objectStore(storeName).get(key));
    await done;
    return row;
  }
  async function writeEncodedJson(value: any): Promise<any> {
    if (value instanceof Blob) {
      await write('{"__atlasBlob":true,"mimeType":' + JSON.stringify(value.type) + ',"chunks":[');
      const chunkHashes: string[] = [];
      let firstChunk = true;
      for (let offset = 0; offset < value.size; offset += BACKUP_CHUNK_BYTES) {
        const bytes = new Uint8Array(await value.slice(offset, offset + BACKUP_CHUNK_BYTES).arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        const encoded = btoa(binary);
        if (!firstChunk) await write(',');
        firstChunk = false;
        await write(JSON.stringify(encoded));
        chunkHashes.push(await sha256Hex(encoded));
      }
      await write(']}');
      return { __atlasBlob: true, mimeType: value.type, chunkHashes };
    }
    if (Array.isArray(value)) {
      await write('[');
      const manifest: any[] = [];
      for (let i = 0; i < value.length; i++) {
        if (i) await write(',');
        manifest.push(await writeEncodedJson(value[i]));
      }
      await write(']');
      return manifest;
    }
    if (value && typeof value === 'object') {
      await write('{');
      const manifest: Record<string, any> = {};
      let first = true;
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
        if (!first) await write(',');
        first = false;
        await write(JSON.stringify(key) + ':');
        manifest[key] = await writeEncodedJson(item);
      }
      await write('}');
      return manifest;
    }
    const safeValue = value === undefined || typeof value === 'function' || typeof value === 'symbol' ? null : value;
    await write(JSON.stringify(safeValue));
    return safeValue;
  }

  try {
    await write('{"format":' + JSON.stringify(BACKUP_FORMAT) +
      ',"version":7,"databaseVersion":' + VERSION +
      ',"createdAt":' + JSON.stringify(createdAt) + ',"stores":{');

    for (let storeIndex = 0; storeIndex < BACKUP_STORES.length; storeIndex++) {
      const storeName = BACKUP_STORES[storeIndex];
      if (storeIndex) await write(',');
      await write(JSON.stringify(storeName) + ':[');
      const keys = await storeKeys(storeName);
      const manifestRows: any[] = [];
      manifestStores[storeName] = manifestRows;

      for (let rowIndex = 0; rowIndex < keys.length; rowIndex++) {
        const raw = await readOne(storeName, keys[rowIndex]);
        if (rowIndex) await write(',');
        // Serialize recursively and write each media chunk immediately.
        manifestRows.push(await writeEncodedJson(raw));
      }
      await write(']');
    }

    const manifest = { format: BACKUP_FORMAT, version: 7, databaseVersion: VERSION, createdAt, stores: manifestStores };
    const checksum = await sha256Hex(JSON.stringify(manifest));
    await write(',"checksum":' + JSON.stringify(checksum) + '}');
    await writable.close();
    return { size: bytesWritten, createdAt };
  } catch (error) {
    try { await writable.abort(error); } catch { /* best-effort cleanup */ }
    throw error;
  } finally {
    database.close();
  }
}

export async function restoreFullBackup(file: File): Promise<{ createdAt: string; counts: Record<string, number> }> {
  if (file.size > 2 * 1024 * 1024 * 1024) throw new Error('Файл резервной копии слишком большой (максимум 2 ГБ).');
  const parsed = await parseBackupJsonStream(file);
  if (!parsed || parsed.format !== BACKUP_FORMAT || ![1, 2, 3, 4, 5, 6, BACKUP_VERSION].includes(parsed.version) || !parsed.stores) {
    throw new Error('Файл не распознан как резервная копия Пути.');
  }
  if (parsed.version >= 2) {
    const { checksum, ...payload } = parsed;
    const canonicalPayload = parsed.version >= 4 ? backupManifestValue(payload) : payload;
    if (typeof checksum !== 'string' || await sha256Hex(JSON.stringify(canonicalPayload)) !== checksum) {
      throw new Error('Проверка целостности не пройдена. Файл повреждён или был изменён; данные не восстановлены.');
    }
  }
  if (parsed.version >= 4) await verifyEncodedBackupBlobs(parsed.stores);
  for (const name of BACKUP_STORES) {
    if (!Array.isArray(parsed.stores[name])) throw new Error('В резервной копии отсутствуют данные раздела: ' + name);
  }
  const restored = Object.fromEntries(BACKUP_STORES.map(name => [name, parsed.stores[name].map(decodeBackupValue)]));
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
    const done = transactionDone(tx);
    for (const name of BACKUP_STORES) {
      const store = tx.objectStore(name);
      store.clear();
      for (const row of restored[name]) store.put(row);
    }
    await done;
    return {
      createdAt: String(parsed.createdAt || ''),
      counts: Object.fromEntries(BACKUP_STORES.map(name => [name, restored[name].length])),
    };
  } finally {
    database.close();
  }
}
