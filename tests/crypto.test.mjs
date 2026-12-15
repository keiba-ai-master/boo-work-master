import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newSalt, derive, deriveForWrapping, sealJSON, unsealJSON, validSecret, encryptBackup, decryptBackup } from '../crypto.js';

test('短いパスコード、空白、単純な繰り返しを拒否', async () => {
  for (const value of ['1'.repeat(20), ' '.repeat(20), '短い', '1234'.repeat(4)]) {
    assert.equal(validSecret(value), false);
    await assert.rejects(encryptBackup({}, value));
  }
});

test('鍵は抽出不可、用途・データ・改訂番号の取り違えは認証に失敗する', async () => {
  const key = await derive(crypto.randomUUID(), newSalt());
  assert.equal(key.extractable, false);
  assert.equal(key.algorithm.name, 'AES-GCM');
  assert.equal(key.algorithm.length, 256);
  await assert.rejects(crypto.subtle.exportKey('raw', key));
  const data = { name: '架空の試験データ' };
  const a = await sealJSON(key, 'state/1', data);
  const b = await sealJSON(key, 'state/1', data);
  assert.notDeepEqual(a.iv, b.iv);
  assert.notDeepEqual(a.box, b.box);
  assert.deepEqual(await unsealJSON(key, 'state/1', a), data);
  for (const label of ['state/2', 'photo/1', 'legacy', 'draft/1']) {
    await assert.rejects(unsealJSON(key, label, a));
  }
  new Uint8Array(a.box)[0] ^= 1;
  await assert.rejects(unsealJSON(key, 'state/1', a));
});

test('写真・記録込みの出力は毎回変わり、誤った鍵・破損したファイルを拒否', async () => {
  const secret = crypto.randomUUID();
  const data = { name: '架空の試験データ', photos: ['data:image/jpeg;base64,test'] };
  const text = await (await encryptBackup(data, secret)).text();
  const a = JSON.parse(text);
  const b = JSON.parse(await (await encryptBackup(data, secret)).text());
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.box, b.box);
  assert.ok(!text.includes(secret) && !text.includes(data.name) && !text.includes('jpeg'));
  assert.deepEqual(await decryptBackup(a, secret), data);
  await assert.rejects(decryptBackup(a, crypto.randomUUID()));
  for (const key of Object.keys(a)) {
    await assert.rejects(decryptBackup({ ...a, [key]: a[key].slice(2) }, secret));
  }
});

test('登録用の一時鍵を包み、抽出不可で復元した鍵で既存の暗号文を開ける', async () => {
  const pass = crypto.randomUUID();
  const salt = newSalt();
  const original = await derive(pass, salt);
  const record = await sealJSON(original, 'state/10', { name: '架空の記録' });
  const temporary = await deriveForWrapping(pass, salt);
  const wrapping = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']);
  const params = { name: 'AES-GCM', iv: crypto.getRandomValues(new Uint8Array(12)) };
  const box = await crypto.subtle.wrapKey('raw', temporary, wrapping, params);
  assert.equal(box.byteLength, 48);
  const restored = await crypto.subtle.unwrapKey('raw', box, wrapping, params,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await assert.rejects(crypto.subtle.exportKey('raw', restored));
  assert.deepEqual(await unsealJSON(restored, 'state/10', record), { name: '架空の記録' });
});
