import { migrate, validate } from './model.js';
import { encodePhoto, photoDigest, readPhoto } from './photos.js';
import { newSalt, derive, seal, unseal, sealJSON, unsealJSON, validSecret, encryptBackup, decryptBackup } from './crypto.js';

let db;
const stores = ['state', 'images', 'drafts'];
export class LegacyDataError extends Error {}
export class StaleWorkspaceError extends Error {
  constructor() {
    super('別の画面で更新されました。再読み込みしてからやり直してください。');
  }
}

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readState(name = 'current') {
  return result(db.transaction('state').objectStore('state').get(name));
}

export async function openWorkspace() {
  const request = indexedDB.open('boo-work-master', 2);
  request.onupgradeneeded = () => {
    for (const store of stores) {
      if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
    }
  };
  request.onblocked = () => alert('旧版の画面をすべて閉じてください。');
  db = await result(request);
  db.onversionchange = () => db.close();
  const state = await readState();
  if (state?.format === 3) return 'unlock';
  if (state !== undefined) {
    validate(state);
    return 'migrate';
  }
  return localStorage.getItem('boo-v1') === null ? 'create' : 'migrate';
}

// 暗号処理はトランザクションの外で完了させる。書き込み直前に版を再照合する。
function write(revision, operation, initializing = false) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    const [state, images, drafts] = stores.map(name => tx.objectStore(name));
    const current = state.get('current');
    let error;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(error || tx.error);
    current.onsuccess = () => {
      try {
        const value = current.result;
        const encrypted = value?.format === 3;
        const wrongFormat = initializing ? encrypted : !encrypted;
        if ((value?.revision ?? 0) !== revision || wrongFormat) {
          throw new StaleWorkspaceError();
        }
        operation(state, images, drafts);
      } catch (cause) {
        error = cause;
        tx.abort();
      }
    };
  });
}

async function readData(record, key) {
  if (record?.format !== 3) throw new StaleWorkspaceError();
  const data = validate(await unsealJSON(key, 'state/' + record.revision, record));
  if (data.revision !== record.revision) throw new StaleWorkspaceError();
  return data;
}

export async function unlock(secret) {
  const record = await readState();
  const key = await derive(secret, record.salt);
  return { key, salt: record.salt, data: await readData(record, key) };
}

async function encryptedState(session, data) {
  const { revision } = data;
  const encrypted = await sealJSON(session.key, 'state/' + revision, validate(data));
  return { format: 3, salt: session.salt, revision, ...encrypted };
}

async function encryptedPhotos(key, add) {
  const encrypted = new Map();
  for (const [id, blob] of add) {
    if (!(blob instanceof Blob) || blob.type !== 'image/jpeg') throw Error('写真を読み込めません。');
    encrypted.set(id, await seal(key, 'photo/' + id, await blob.arrayBuffer()));
  }
  return encrypted;
}

async function snapshot(ids, revision) {
  const tx = db.transaction(stores);
  const images = tx.objectStore('images');
  const [state, ...values] = await Promise.all([
    result(tx.objectStore('state').get('current')), ...ids.map(id => result(images.get(id)))
  ]);
  if ((state?.revision ?? 0) !== revision) throw new StaleWorkspaceError();
  return values;
}

export async function getImages(session, ids) {
  const records = await snapshot(ids, session.data.revision);
  const photos = [];
  for (const [i, record] of records.entries()) {
    const bytes = await unseal(session.key, 'photo/' + ids[i], record);
    photos.push(new Blob([bytes], { type: 'image/jpeg' }));
  }
  return photos;
}

// 旧 localStorage は直近の案件と異なることがある。原本を別途暗号化し、照合後にのみ平文を除去。
export async function reconcileLegacy(session) {
  const raw = localStorage.getItem('boo-v1');
  if (raw === null) return true;
  const archived = await readState('legacy');
  if (!archived || (await unsealJSON(session.key, 'legacy', archived)) !== raw) return false;
  if (localStorage.getItem('boo-v1') !== raw) return false;
  localStorage.removeItem('boo-v1');
  return localStorage.getItem('boo-v1') === null;
}

export async function initialize(secret, recovery) {
  if (!validSecret(secret)) throw Error('長いパスコードを使用してください。');
  const previous = await readState();
  if (previous?.format === 3 || (previous && recovery)) throw new StaleWorkspaceError();
  const raw = localStorage.getItem('boo-v1');
  let initial = previous || recovery?.data;
  if (!initial) {
    try {
      initial = migrate(raw === null ? [] : JSON.parse(raw));
    } catch {
      throw new LegacyDataError('旧データを移行できません。');
    }
  }
  const revision = previous?.revision ?? 0;
  const ids = initial.photos.map(p => p.id);
  const add = recovery?.add || new Map();
  if (!recovery) {
    const blobs = await snapshot(ids, revision);
    const count = await result(db.transaction('images').objectStore('images').count());
    if (count !== ids.length) throw Error('未参照の写真があります。');
    ids.forEach((id, i) => add.set(id, blobs[i]));
  }
  const salt = newSalt();
  const key = await derive(secret, salt);
  const data = { ...initial, revision: revision + 1 };
  const session = { key, salt, data };
  const record = await encryptedState(session, data);
  const photos = await encryptedPhotos(key, add);
  const legacy = raw === null ? null : await sealJSON(key, 'legacy', raw);
  // 移行前の平文を置換する前に復号と参照の確認を済ませる。
  await readData(record, key);
  for (const [id, photo] of photos) await unseal(key, 'photo/' + id, photo);
  if (localStorage.getItem('boo-v1') !== raw) throw new StaleWorkspaceError();
  await write(revision, (state, images) => {
    state.put(record, 'current');
    if (legacy) state.put(legacy, 'legacy');
    images.clear();
    for (const [id, photo] of photos) images.put(photo, id);
  }, true);
  await readData(await readState(), key);
  return session;
}

export async function commit(session, next, { replace = false, add = new Map(), remove = [] } = {}, draftId) {
  const revision = session.data.revision;
  const data = { ...next, revision: revision + 1 };
  const record = await encryptedState(session, data);
  const photos = await encryptedPhotos(session.key, add);
  await write(revision, (state, images, drafts) => {
    if (replace) {
      images.clear();
      drafts.clear();
    }
    if (draftId) drafts.delete(draftId);
    for (const id of remove) images.delete(id);
    for (const [id, photo] of photos) images.put(photo, id);
    state.put(record, 'current');
  });
  return data;
}

export async function saveDraft(session, id, draft) {
  const revision = draft.revision;
  const box = await sealJSON(session.key, 'draft/' + id, draft);
  await write(revision, (state, images, drafts) => drafts.put({ id, ...box }, id));
}

export function deleteDraft(session, id) {
  return write(session.data.revision, (state, images, drafts) => drafts.delete(id));
}

export async function readDrafts(session) {
  const all = await result(db.transaction('drafts').objectStore('drafts').getAll());
  return Promise.all(all.map(async record => ({
    ...await unsealJSON(session.key, 'draft/' + record.id, record), id: record.id
  })));
}

export async function hasArchive() {
  return Boolean(await readState('legacy'));
}

export async function backup(session, secret, archive = false) {
  if (archive) {
    await getImages(session, []);
    const original = await unsealJSON(session.key, 'legacy', await readState('legacy'));
    return encryptBackup(JSON.parse(original), secret);
  }
  const { version, customers, jobs, photos } = session.data;
  const blobs = await getImages(session, photos.map(photo => photo.id));
  const output = { version, customers, jobs, photos: [] };
  for (const [i, photo] of photos.entries()) {
    output.photos.push({
      ...photo, image: await encodePhoto(blobs[i]), sha256: await photoDigest(blobs[i])
    });
  }
  return encryptBackup(output, secret);
}

export async function parseBackup(file, secret) {
  const raw = JSON.parse(await file.text());
  // 旧平文ファイルの取込は明示した場合だけ。暗号認証失敗時に平文扱いしない。
  const input = secret === null ? raw : await decryptBackup(raw, secret);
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
