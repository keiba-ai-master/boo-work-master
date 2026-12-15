const maxSide = 1920;

async function decode(file) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

export async function compress(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)) throw new Error('未対応の形式です。');
  const image = await decode(file);
  const canvas = document.createElement('canvas');
  const ratio = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  // iOS の連続撮影時に描画用のメモリを保持し続けない。
  canvas.width = canvas.height = 0;
  if (!jpeg) throw new Error('写真を変換できません。');
  return jpeg;
}

export function encodePhoto(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function photoDigest(blob) {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function readPhoto(value, sha256) {
  const prefix = 'data:image/jpeg;base64,';
  if (typeof value !== 'string' || !value.startsWith(prefix + '/9j/')) throw new Error('画像形式が不正です。');
  const binary = atob(value.slice(prefix.length));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'image/jpeg' });
  // 初期の 0.2 バックアップにはハッシュがない。
  if (sha256 !== undefined && sha256 !== await photoDigest(blob)) throw new Error('写真が破損しています。');
  await validatePhoto(blob);
  return blob;
}

// 旧版の保存写真も、復元時と同じ条件で読み出せることを確かめる。
export async function validatePhoto(blob) {
  if (!(blob instanceof Blob) || blob.type !== 'image/jpeg') throw Error('写真形式が不正です。');
  const start = new Uint8Array(await blob.slice(0, 3).arrayBuffer());
  const end = new Uint8Array(await blob.slice(-2).arrayBuffer());
  // 一部ブラウザは末尾が欠落した JPEG でも decode() を成功させる。
  if (start[0] !== 255 || start[1] !== 216 || start[2] !== 255 || end[0] !== 255 || end[1] !== 217) {
    throw Error('写真が破損しています。');
  }
  const image = await decode(blob);
  if (Math.max(image.naturalWidth, image.naturalHeight) > maxSide) throw new Error('画像サイズが不正です。');
}
