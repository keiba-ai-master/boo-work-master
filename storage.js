import { migrate, validate } from './model.js';
import { encodePhoto, readPhoto } from './photos.js';

let db;
export class StaleWorkspaceError extends Error {
  constructor() {
    super('別の画面で更新されました。再読み込みしてからやり直してください。');
  }
}

const stores = ['state', 'images'];

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function openWorkspace() {
  const request = indexedDB.open('boo-work-master', 1);
  request.onupgradeneeded = () => {
    for (const store of stores) request.result.createObjectStore(store);
  };
  db = await requestResult(request);
  db.onversionchange = () => db.close();
  const saved = await requestResult(db.transaction('state').objectStore('state').get('current'));
  if (saved) return validate(saved);

  const legacy = localStorage.getItem('boo-v1');
  return commit(migrate(legacy === null ? [] : JSON.parse(legacy)), 0);
}

export function getImage(id) {
  return requestResult(db.transaction('images').objectStore('images').get(id));
}

// 改訂番号の確認と全書き込みを一つのトランザクションにまとめる。
export function commit(next, revision, { replace = false, add = new Map(), remove = [] } = {}) {
  const value = { ...validate(next), revision: revision + 1 };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    const state = tx.objectStore('state');
    const images = tx.objectStore('images');
    const current = state.get('current');
    let error;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(error || tx.error);
    current.onsuccess = () => {
      try {
        if ((current.result?.revision ?? 0) !== revision) {
          throw new StaleWorkspaceError();
        }
        if (replace) images.clear();
        for (const id of remove) images.delete(id);
        for (const [id, blob] of add) images.put(blob, id);
        state.put(value, 'current');
      } catch (e) {
        error = e;
        tx.abort();
      }
    };
  });
}

export async function backup({ version, revision, customers, jobs, photos }) {
  // 別タブの復元前後の情報が混ざらないよう、同じ読み取りトランザクションで取得する。
  const tx = db.transaction(stores);
  const images = tx.objectStore('images');
  const [state, ...blobs] = await Promise.all([
    requestResult(tx.objectStore('state').get('current')),
    ...photos.map(photo => requestResult(images.get(photo.id)))
  ]);
  if (state.revision !== revision) throw new StaleWorkspaceError();
  const output = { version, customers, jobs, photos: [] };
  for (const [i, photo] of photos.entries()) {
    output.photos.push({ ...photo, image: await encodePhoto(blobs[i]) });
  }
  return new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' });
}

export async function parseBackup(file) {
  const input = JSON.parse(await file.text());
  if (Array.isArray(input)) return { data: migrate(input), add: new Map() };
  validate(input);
  const add = new Map();
  const photos = [];
  for (const { image, ...metadata } of input.photos) {
    add.set(metadata.id, await readPhoto(image));
    photos.push(metadata);
  }
  return { data: { version: 2, customers: input.customers, jobs: input.jobs, photos }, add };
}
