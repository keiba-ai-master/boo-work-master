// 端末内の WebAuthn PRF。認証器の署名と既存データの復号を両方検証する。
const utf8 = new TextEncoder();
const random = () => crypto.getRandomValues(new Uint8Array(32));
const rpId = () => location.hostname;

function requireValid(ok) {
  if (!ok) throw Error('パスキーを確認できません。');
}

function equal(a, b) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function encode(value) {
  return btoa(String.fromCharCode(...value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

// 任意の対応状況 API が false を返したり応答しない場合も、実際の認証結果で判断する。
// ここでは呼び出しに必要な機能と、埋め込みではない安全な画面だけを確認する。
export function passkeyIssue(enrolling = false) {
  try {
    return checkBrowser(enrolling);
  } catch {
    return 'この画面ではパスキーへのアクセスが制限されています。';
  }
}

function checkBrowser(enrolling) {
  if (!window.isSecureContext) return 'パスキーには HTTPS 接続が必要です。';
  if (window.top !== window) return '埋め込み画面ではパスキーを使えません。';
  if (!window.PublicKeyCredential || typeof navigator.credentials?.get !== 'function') {
    return 'この画面ではパスキーを使えません。';
  }
  if (enrolling) {
    const response = window.AuthenticatorAttestationResponse?.prototype;
    if (typeof navigator.credentials.create !== 'function' ||
        !['getPublicKey', 'getPublicKeyAlgorithm', 'getAuthenticatorData'].every(k => typeof response?.[k] === 'function')) {
      return 'この画面ではパスキーの登録に必要な機能が使えません。';
    }
  }
  return '';
}

async function verifyContext(credential, challenge, type, authData) {
  requireValid(credential.type === 'public-key' && credential.authenticatorAttachment !== 'cross-platform');
  const client = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(credential.response.clientDataJSON));
  requireValid(client.type === type && client.origin === location.origin && !client.crossOrigin &&
    client.challenge === encode(challenge));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(rpId())));
  // UP (操作あり) と UV (端末の本人確認済み) の両方を必須にする。
  requireValid(authData.length >= 37 && equal(authData.subarray(0, 32), hash) && (authData[32] & 5) === 5);
}

export async function createPasskey(signal) {
  const challenge = random();
  const handle = random();
  const label = 'Boo WORK ' + encode(handle).slice(0, 6);
  const credential = await navigator.credentials.create({
    signal,
    publicKey: {
      challenge, rp: { id: rpId(), name: 'Boo WORK MASTER' },
      user: { id: handle, name: label, displayName: label },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: {
        authenticatorAttachment: 'platform', residentKey: 'required',
        requireResidentKey: true, userVerification: 'required'
      },
      timeout: 60000, attestation: 'none', extensions: { prf: {} }
    }
  });
  const auth = new Uint8Array(credential.response.getAuthenticatorData());
  await verifyContext(credential, challenge, 'webauthn.create', auth);
  const id = new Uint8Array(credential.rawId);
  requireValid(id.length > 0 && id.length <= 1023 && (auth[32] & 64) && auth.length > 55 &&
    (auth[53] * 256 + auth[54]) === id.length && equal(auth.subarray(55, 55 + id.length), id));
  requireValid(credential.response.getPublicKeyAlgorithm() === -7);
  const spki = new Uint8Array(credential.response.getPublicKey());
  requireValid(spki.length);
  if (credential.getClientExtensionResults().prf?.enabled === false) {
    throw new DOMException('PRF', 'NotSupportedError');
  }
  return { version: 1, id, spki, input: random() };
}

// ES256 の WebAuthn 署名は ASN.1 DER。Web Crypto は固定長の r || s が必要。
function signatureBytes(signature) {
  const bytes = new Uint8Array(signature);
  requireValid(bytes.length >= 8 && bytes.length <= 72 && bytes[0] === 48 && bytes[1] === bytes.length - 2);
  const output = new Uint8Array(64);
  let offset = 2;
  for (const end of [32, 64]) {
    requireValid(bytes[offset++] === 2);
    const size = bytes[offset++];
    requireValid(size > 0 && size <= 33 && offset + size <= bytes.length && bytes[offset] < 128);
    const pad = bytes[offset] === 0 ? 1 : 0;
    requireValid(size - pad <= 32 && (!pad || (size > 1 && bytes[offset + 1] >= 128)));
    output.set(bytes.subarray(offset + pad, offset + size), end - size + pad);
    offset += size;
  }
  requireValid(offset === bytes.length);
  return output;
}

async function verifySignature(credential, challenge, binding) {
  const response = credential.response;
  const auth = new Uint8Array(response.authenticatorData);
  await verifyContext(credential, challenge, 'webauthn.get', auth);
  requireValid(equal(new Uint8Array(credential.rawId), binding.id));
  const publicKey = await crypto.subtle.importKey('spki', binding.spki,
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const signed = new Uint8Array(auth.length + 32);
  signed.set(auth);
  signed.set(new Uint8Array(await crypto.subtle.digest('SHA-256', response.clientDataJSON)), auth.length);
  requireValid(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' },
    publicKey, signatureBytes(response.signature), signed));
}

// Safari のユーザー操作要件のため、クリックから get() まで非同期処理を挟まない。
export async function usePasskey(binding, salt, signal, enrollingKey) {
  const { version, id, spki, input } = binding;
  requireValid(version === 1 && id instanceof Uint8Array && id.length > 0 && id.length <= 1023 &&
    spki instanceof Uint8Array && spki.length <= 256 && input instanceof Uint8Array && input.length === 32);
  const challenge = random();
  const credential = await navigator.credentials.get({
    signal,
    publicKey: {
      challenge, rpId: rpId(), userVerification: 'required', timeout: 60000,
      allowCredentials: [{ id, type: 'public-key', transports: ['internal'] }],
      extensions: { prf: { eval: { first: input } } }
    }
  });
  const result = new Uint8Array(credential.getClientExtensionResults().prf?.results?.first);
  try {
    if (result.length !== 32 || !result.some(byte => byte !== 0)) {
      throw new DOMException('PRF', 'NotSupportedError');
    }
    await verifySignature(credential, challenge, binding);
    const material = await crypto.subtle.importKey('raw', result, 'HKDF', false, ['deriveKey']);
    const info = utf8.encode(JSON.stringify(['boo/passkey/1', location.origin, encode(id), encode(spki), encode(input)]));
    const wrapping = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info }, material,
      { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']
    );
    const iv = enrollingKey ? crypto.getRandomValues(new Uint8Array(12)) : binding.iv;
    requireValid(iv instanceof Uint8Array && iv.length === 12 && !signal.aborted);
    const algorithm = { name: 'AES-GCM', iv, additionalData: info, tagLength: 128 };
    const box = enrollingKey ? await crypto.subtle.wrapKey('raw', enrollingKey, wrapping, algorithm) : binding.box;
    requireValid(box instanceof ArrayBuffer && box.byteLength === 48);
    const key = await crypto.subtle.unwrapKey('raw', box, wrapping, algorithm,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return { key, binding: { version, id, spki, input, iv, box } };
  } finally {
    result.fill(0);
  }
}
