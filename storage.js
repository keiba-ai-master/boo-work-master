import { migrate, validate } from './model.js';
import { encodePhoto, photoDigest, readPhoto } from './photos.js';

let db;
export class LegacyDataError extends Error {}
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
  let initial;
  try {
    initial = migrate(legacy === null ? [] : JSON.parse(legacy));
  } catch (cause) {
    throw new LegacyDataError('旧データを移行できません。', { cause });
  }
  try {
    return await commit(initial, 0);
  } catch (error) {
    // 初回起動が重なった場合、先に移行が完了したタブの結果を使用する。
    if (!(error instanceof StaleWorkspaceError)) throw error;
    return validate(await requestResult(db.transaction('state').objectStore('state').get('current')));
  }
}

// 一覧表示と出力のどちらも、別タブの復元前後のデータを混ぜない。
export async function getImages(ids, revision) {
  const tx = db.transaction(stores);
  const images = tx.objectStore('images');
  const [state, ...blobs] = await Promise.all([
    requestResult(tx.objectStore('state').get('current')),
    ...ids.map(id => requestResult(images.get(id)))
  ]);
  if (state.revision !== revision) throw new StaleWorkspaceError();
  return blobs;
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
  const blobs = await getImages(photos.map(photo => photo.id), revision);
  const output = { version, customers, jobs, photos: [] };
  for (const [i, photo] of photos.entries()) {
    output.photos.push({
      ...photo, image: await encodePhoto(blobs[i]), sha256: await photoDigest(blobs[i])
    });
  }
  return new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' });
}

export async function parseBackup(file) {
  const input = JSON.parse(await file.text());
  if (Array.isArray(input)) {
    // 手動の全件置換では、他のアプリの配列を旧案件として取り込まない。
    if (!input.length || !input.every(row => typeof row?.name === 'string' && typeof row.stage === 'string')) {
      throw new Error('旧版の案件を確認できません。');
    }
    return { data: migrate(input), add: new Map() };
  }
  validate(input);
  if (!input.customers.length) throw new Error('空のバックアップです。');
  const add = new Map();
  const photos = [];
  for (const { image, sha256, ...metadata } of input.photos) {
    add.set(metadata.id, await readPhoto(image, sha256));
    photos.push(metadata);
  }
  return { data: { version: 2, customers: input.customers, jobs: input.jobs, photos }, add };
}
