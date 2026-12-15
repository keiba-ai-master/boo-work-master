// Web Crypto のみを使用。通常のデータ鍵は抽出不可。登録時のみ wrapKey 専用の一時鍵を再導出。
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const iterations = 600000;
const backupType = 'Boo WORK MASTER / encrypted backup / 1';

export function newSalt() {
  return crypto.getRandomValues(new Uint8Array(16));
}

export function validSecret(value) {
  const chars = Array.from(value.trim());
  return chars.length >= 12 && new Set(chars).size >= 5;
}

export function derive(secret, salt) {
  return passwordKey(secret, salt, false);
}

export function deriveForWrapping(secret, salt) {
  return passwordKey(secret, salt, true);
}

async function passwordKey(secret, salt, wrap) {
  if (!(salt instanceof Uint8Array) || salt.length !== 16 || !secret) throw Error('鍵の設定を確認してください。');
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, material,
    { name: 'AES-GCM', length: 256 }, wrap, wrap ? ['decrypt'] : ['encrypt', 'decrypt']
  );
}

function params(iv, purpose) {
  if (!(iv instanceof Uint8Array) || iv.length !== 12) throw Error('不正な形式です。');
  return { name: 'AES-GCM', iv, additionalData: encoder.encode('boo/v3/' + purpose), tagLength: 128 };
}

export async function seal(key, purpose, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = await crypto.subtle.encrypt(params(iv, purpose), key, bytes);
  return { iv, box };
}

export function unseal(key, purpose, record) {
  return crypto.subtle.decrypt(params(record.iv, purpose), key, record.box);
}

export function sealJSON(key, purpose, value) {
  return seal(key, purpose, encoder.encode(JSON.stringify(value)));
}

export async function unsealJSON(key, purpose, record) {
  return JSON.parse(decoder.decode(await unseal(key, purpose, record)));
}

function base64(bytes) {
  let out = '';
  for (let n = 0; n < bytes.length; n += 16384) {
    out += String.fromCharCode(...bytes.subarray(n, n + 16384));
  }
  return btoa(out);
}

function bytes(text) {
  if (typeof text !== 'string') throw Error('形式が不正です。');
  const binary = atob(text);
  const result = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) result[i] = binary.charCodeAt(i);
  return result;
}

// 端末用の鍵を持ち出さない。出力ごとに独立した salt と鍵を使う。
export async function encryptBackup(value, secret) {
  if (!validSecret(secret)) throw Error('合言葉を確認してください。');
  const salt = newSalt();
  const key = await derive(secret, salt);
  const { iv, box } = await sealJSON(key, backupType, value);
  return new Blob([JSON.stringify({
    format: backupType, salt: base64(salt), iv: base64(iv), box: base64(new Uint8Array(box))
  })], { type: 'application/json' });
}

export async function decryptBackup(record, secret) {
  if (record?.format !== backupType || Object.keys(record).length !== 4) throw Error('暗号化ファイルではありません。');
  const key = await derive(secret, bytes(record.salt));
  return unsealJSON(key, backupType, { iv: bytes(record.iv), box: bytes(record.box) });
}
