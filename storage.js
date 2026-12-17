import { migrate, validate } from './model.js';
import { encodePhoto, photoDigest, readPhoto, validatePhoto } from './photos.js';
import { newSalt, derive, deriveForWrapping, seal, unseal, sealJSON, unsealJSON, validSecret, encryptBackup, decryptBackup } from './crypto.js';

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

// 0.2 の DB は、暗号化と照合を終えるまで版1のまま開く。
async function connect() {
  const request = indexedDB.open('boo-work-master');
  request.onupgradeneeded = () => {
    request.result.createObjectStore('state');
    request.result.createObjectStore('images');
  };
  const connection = await result(request);
  connection.onversionchange = () => connection.close();
  return connection;
}

export async function openWorkspace() {
  db = await connect();
  const state = await readState();
  if (state?.format === 3 && db.version === 2) return 'unlock';
  if (db.version > 2) throw Error('新しい版が必要です。');
  if (state !== undefined) {
    validate(state);
    return 'migrate';
  }
  // 親レコードの欠落を空の保存領域と誤認し、写真や下書きを消さない。
  const tx = db.transaction(db.objectStoreNames);
  const counts = await Promise.all([...db.objectStoreNames].map(name => result(tx.objectStore(name).count())));
  if (counts.some(Boolean)) throw Error('保存領域の整合性を確認してください。');
  return localStorage.getItem('boo-v1') === null ? 'create' : 'migrate';
}

// 版の比較と書き込みを同じトランザクションで行う。
function guardedWrite(tx, revision, operation, initializing, fail, salt) {
  const [state, images, drafts] = stores.map(name => tx.objectStore(name));
  const current = state.get('current');
  current.onsuccess = () => {
    try {
      const value = current.result;
      const encrypted = value?.format === 3;
      if ((value?.revision ?? 0) !== revision || encrypted === initializing ||
          (!initializing && !equalBytes(value.salt, salt))) {
        throw new StaleWorkspaceError();
      }
      operation(state, images, drafts);
    } catch (cause) {
      fail(cause);
      tx.abort();
    }
  };
}

function write(revision, operation, salt, initializing = false) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    let error;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(error || tx.error);
    guardedWrite(tx, revision, operation, initializing, cause => { error = cause; }, salt);
  });
}

// ストア追加と平文の置換を一括確定。容量不足時は DB の版も元に戻す。
async function initializeStores(revision, operation) {
  if (db.version === 2) return write(revision, operation, null, true);
  db.close();
  const request = indexedDB.open('boo-work-master', 2);
  let upgraded = false;
  let error;
  request.onblocked = () => alert('旧版の画面をすべて閉じてください。');
  request.onupgradeneeded = () => {
    upgraded = true;
    request.result.createObjectStore('drafts');
    guardedWrite(request.transaction, revision, operation, true, cause => { error = cause; });
  };
  try {
    db = await result(request);
  } catch (cause) {
    db = await connect();
    throw error || cause;
  }
  db.onversionchange = () => request.result.close();
  if (!upgraded) throw new StaleWorkspaceError();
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

// オプションの保護鍵は既存の state に別レコードとして保持。案件・写真・版番号は変えない。
export async function passkeyRecord() {
  const state = db.transaction('state').objectStore('state');
  const [binding, current] = await Promise.all([result(state.get('passkey')), result(state.get('current'))]);
  return binding ? { binding, salt: current.salt } : null;
}

function equalBytes(a, b) {
  if (!a || !b) return false;
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

export async function verifyPasscode(session, secret, enabling) {
  const current = await readState();
  if (current.revision !== session.data.revision || !equalBytes(current.salt, session.salt)) {
    throw new StaleWorkspaceError();
  }
  const key = await (enabling ? deriveForWrapping : derive)(secret, current.salt);
  await readData(current, key);
  return key;
}

export async function unlockWithKey(key) {
  const current = await readState();
  return { key, salt: current.salt, data: await readData(current, key) };
}

export async function checkPasskey(binding) {
  const saved = await readState('passkey');
  if (saved?.version !== 1 || !['id', 'spki', 'input', 'iv', 'box'].every(k => equalBytes(binding[k], saved[k]))) {
    throw new StaleWorkspaceError();
  }
}

export async function changePasskey(session, previous, enrollment, signal) {
  // 必ずラップを解いた鍵で既存の暗号文を検証してから登録する。
  if (enrollment) await unlockWithKey(enrollment.key);
  return write(session.data.revision, state => {
    if (signal.aborted || session.locked || document.hidden) throw new StaleWorkspaceError();
    const tx = state.transaction;
    function cancel() {
      try { tx.abort(); } catch { /* すでに確定した場合は取り消せない */ }
    }
    const cleanup = () => signal.removeEventListener('abort', cancel);
    signal.addEventListener('abort', cancel, { once: true });
    tx.addEventListener('complete', cleanup);
    tx.addEventListener('abort', cleanup);
    if (enrollment) {
      state.add(enrollment.binding, 'passkey');
    } else {
      const request = state.get('passkey');
      request.onsuccess = () => {
        // 壊れたレコードをパスコードで解除後に削除できるようにする。
        const current = request.result;
        const same = current && (equalBytes(current.box, previous.box) || (!current.box && !previous.box));
        if (signal.aborted || session.locked || document.hidden || !same) {
          state.transaction.abort();
          return;
        }
        state.delete('passkey');
      };
    }
  }, session.salt);
}

// 無操作ロックはこの保存領域だけの設定。案件の版やバックアップには含めない。
export async function idleLockEnabled(session) {
  const setting = await readState('idle');
  if (setting === undefined) return false;
  return (await unsealJSON(session.key, 'idle', setting)) !== false;
}

export async function setIdleLock(session, enabled) {
  const record = await sealJSON(session.key, 'idle', enabled);
  await write(session.data.revision, state => {
    if (session.locked || document.hidden) throw new StaleWorkspaceError();
    state.put(record, 'idle');
  }, session.salt);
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

async function snapshot(ids, revision, salt) {
  const tx = db.transaction(['state', 'images']);
  const images = tx.objectStore('images');
  const [state, ...values] = await Promise.all([
    result(tx.objectStore('state').get('current')), ...ids.map(id => result(images.get(id)))
  ]);
  if ((state?.revision ?? 0) !== revision || (salt && !equalBytes(state?.salt, salt))) {
    throw new StaleWorkspaceError();
  }
  return values;
}

export async function getImages(session, ids) {
  const records = await snapshot(ids, session.data.revision, session.salt);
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
  const count = await result(db.transaction('images').objectStore('images').count());
  if (count !== (recovery ? 0 : ids.length)) throw Error('未参照の写真があります。');
  if (!recovery) {
    const blobs = await snapshot(ids, revision);
    for (const [i, blob] of blobs.entries()) {
      await validatePhoto(blob);
      add.set(ids[i], blob);
    }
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
  await initializeStores(revision, (state, images) => {
    state.put(record, 'current');
    if (legacy) state.put(legacy, 'legacy');
    images.clear();
    for (const [id, photo] of photos) images.put(photo, id);
  });
  await readData(await readState(), key);
  return session;
}

// 案件が同じ版でも下書きや端末設定は変わり得る。確認前と確定直前に同じ範囲を読む。
function readBoundary(tx, done) {
  const state = tx.objectStore('state');
  const current = state.get('current');
  const settings = ['passkey', 'idle', 'legacy'].map(name => state.get(name));
  const drafts = tx.objectStore('drafts').getAll();
  // 最後のリクエストのコールバック内なら Safari でも同一トランザクションを使える。
  drafts.onsuccess = () => {
    const record = current.result;
    const entries = [...settings.map(r => r.result), ...drafts.result];
    done({
      format: record?.format, revision: record?.revision, salt: record?.salt, count: drafts.result.length,
      stamp: JSON.stringify([record?.iv, ...entries.map(r => r?.iv)])
    });
  };
}

export function replacementBoundary(session) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['state', 'drafts']);
    tx.onabort = () => reject(tx.error);
    readBoundary(tx, boundary => {
      if (boundary.format !== 3 || !Number.isSafeInteger(boundary.revision) ||
          !(boundary.salt instanceof Uint8Array) || boundary.salt.length !== 16 ||
          (session && (session.locked || session.data.revision !== boundary.revision ||
                       !equalBytes(session.salt, boundary.salt)))) return reject(new StaleWorkspaceError());
      resolve(boundary);
    });
  });
}

// 旧データを復号したり別の鍵に付け替えたりせず、新しい空の暗号文を作ってから一括置換する。
export async function resetWorkspace(boundary, secret, signal) {
  if (!validSecret(secret) || signal.aborted) throw Error();
  const salt = newSalt();
  const key = await derive(secret, salt);
  const empty = { ...migrate([]), revision: boundary.revision + 1 };
  const record = await encryptedState({ key, salt }, empty);
  await readData(record, key);
  await replaceAll(boundary, record, new Map(), signal, true);
}

function replaceAll(boundary, record, photos, signal, reset = false) {
  return new Promise((resolve, reject) => {
    if (signal.aborted || document.hidden) throw new StaleWorkspaceError();
    const tx = db.transaction(stores, 'readwrite', { durability: 'strict' });
    let failure;
    function cancel() {
      try { tx.abort(); } catch { /* 確定済み */ }
    }
    function hide() {
      if (document.hidden) cancel();
    }
    function cleanup() {
      signal.removeEventListener('abort', cancel);
      document.removeEventListener('visibilitychange', hide);
    }
    signal.addEventListener('abort', cancel, { once: true });
    document.addEventListener('visibilitychange', hide);
    tx.oncomplete = () => { cleanup(); resolve(); };
    tx.onabort = () => { cleanup(); reject(failure || tx.error || new StaleWorkspaceError()); };
    readBoundary(tx, latest => {
      try {
        if (signal.aborted || document.hidden || latest.format !== 3 || latest.revision !== boundary.revision ||
            !equalBytes(latest.salt, boundary.salt) || latest.stamp !== boundary.stamp ||
            record.revision !== latest.revision + 1) throw new StaleWorkspaceError();
        const state = tx.objectStore('state');
        const images = tx.objectStore('images');
        if (reset) {
          // 別ストレージの旧平文を誤って取り込んだり消したりしない。
          if (localStorage.getItem('boo-v1') !== null) throw new LegacyDataError();
          state.clear();
        }
        images.clear();
        tx.objectStore('drafts').clear();
        for (const [id, photo] of photos) images.put(photo, id);
        state.put(record, 'current');
      } catch (error) {
        failure = error;
        cancel();
      }
    });
  });
}

export async function commit(session, next, { replace, signal, add = new Map(), remove = [] } = {}, draftId) {
  const revision = session.data.revision;
  const data = { ...next, revision: revision + 1 };
  const record = await encryptedState(session, data);
  const photos = await encryptedPhotos(session.key, add);
  if (replace) {
    if (photos.size !== data.photos.length || !equalBytes(replace.salt, session.salt) ||
        replace.revision !== revision) throw new StaleWorkspaceError();
    await readData(record, session.key);
    for (const { id } of data.photos) await unseal(session.key, 'photo/' + id, photos.get(id));
    await replaceAll(replace, record, photos, signal);
    return data;
  }
  await write(revision, (state, images, drafts) => {
    if (session.locked) throw new StaleWorkspaceError();
    if (draftId) drafts.delete(draftId);
    for (const id of remove) images.delete(id);
    for (const [id, photo] of photos) images.put(photo, id);
    state.put(record, 'current');
  }, session.salt);
  return data;
}

export async function saveDraft(session, id, draft) {
  const revision = draft.revision;
  const box = await sealJSON(session.key, 'draft/' + id, draft);
  await write(revision, (state, images, drafts) => drafts.put({ id, ...box }, id), session.salt);
}

export function deleteDraft(session, id) {
  return write(session.data.revision, (state, images, drafts) => drafts.delete(id), session.salt);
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
    await validatePhoto(blobs[i]);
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
