import { validSecret } from './crypto.js';

const rule = '12文字以上、5種類以上の文字を使ってください。推測されにくい長いフレーズを推奨します。';
const lockAfter = 5 * 60 * 1000;
const awayLimit = 30 * 1000;

function password(name, label, creating) {
  return `<label>${label}
    <input type="password" name="${name}" autocomplete="off" autocapitalize="none"
      spellcheck="false" required maxlength="256" ${creating ? 'minlength="12"' : ''}>
  </label>`;
}

function check(form, creating) {
  const secret = form.elements.secret.value;
  if (creating && !validSecret(secret)) throw Error(rule);
  if (creating && secret !== form.elements.repeat.value) throw Error('確認用の入力と一致しません。');
  return secret;
}

let failures = 0;
let retryAt = 0;
export function gate(view, mode, enter, available) {
  const creating = mode !== 'unlock';
  const migrating = mode === 'migrate';
  view.innerHTML = `<section class="gate">
    <div class="lockMark"><svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 1 1 10 0v3M12 15v2"/>
    </svg></div>
    <h1>${creating ? 'パスコードを設定' : 'ロックを解除'}</h1>
    <p>${creating ? 'この端末の記録と写真を暗号化します。パスコードは再発行できません。' : 'この端末で設定したパスコードを入力してください。'}</p>
    ${migrating ? '<p class="warning">旧版のすべての画面を閉じ、バックアップを確保してください。旧データを暗号化し、確認後に元の平文を取り除きます。</p>' : ''}
    <button id="passkeyUnlock" type="button" hidden>Face ID などで解除</button>
    <form id="access" autocomplete="off">
      ${password('secret', 'パスコード', creating)}
      ${creating ? `<small>${rule}</small>${password('repeat', 'もう一度入力', true)}` : ''}
      <p role="alert"></p>
      <button type="submit">${creating ? '設定して暗号化' : 'ロック解除'}</button>
    </form>
    <small>5分間操作しないとロックします。画面を離れると即座に内容を隠し、30秒でロックします。</small>
  </section>`;
  const form = view.querySelector('#access');
  const error = form.querySelector('[role=alert]');
  const submit = form.querySelector('button');
  const biometric = view.querySelector('#passkeyUnlock');
  if (!creating) available().then(record => {
    if (!record || !form.isConnected) return;
    view.querySelector('.gate > p').textContent = '端末の本人確認またはアプリのパスコードで解除できます。';
    biometric.hidden = false;
    biometric.onclick = () => authenticate(record);
  }).catch(() => {}); // 確認できない環境では常に従来の入力欄を残す。
  form.onsubmit = event => {
    event.preventDefault();
    authenticate();
  };
  async function authenticate(record) {
    if (submit.disabled) return;
    if (Date.now() < retryAt) {
      error.textContent = `あと${Math.ceil((retryAt - Date.now()) / 1000)}秒お待ちください。`;
      return;
    }
    let secret;
    try {
      if (!record) secret = check(form, creating);
    } catch (e) {
      error.textContent = e.message;
      return;
    }
    submit.disabled = biometric.disabled = true;
    error.textContent = creating ? '暗号化しています。画面を閉じないでください。' : '確認しています…';
    form.reset();
    try {
      await enter(secret, record);
      failures = retryAt = 0;
    } catch {
      if (!creating && !record) {
        failures++;
        if (failures >= 3) retryAt = Date.now() + Math.min(60, 2 ** (failures - 3)) * 1000;
      }
      error.textContent = record ? 'パスキーで解除できません。アプリのパスコードで解除できます。' :
        creating ? '移行できません。旧版の写真・空き容量を確認してください。サイトデータは削除しないでください。' :
        '解除できません。パスコードまたは保存データを確認してください。';
      submit.disabled = biometric.disabled = false;
    }
  }
}

// iOS でのユーザー操作を保つため、作成と復号確認をそれぞれタップから直接呼ぶ。
export function setupPasskey(enabling, verify, create, save) {
  const dialog = document.querySelector('dialog');
  const controller = new AbortController();
  const signal = controller.signal;
  dialog.innerHTML = `<form autocomplete="off">
    <h2>${enabling ? 'パスキーを登録' : 'パスキー解除をオフにする'}</h2>
    <p>${enabling ? '最初にアプリのパスコードで本人確認します。' :
      'この保存領域の解除用の鍵を削除します。記録と写真は残ります。次回からアプリのパスコードが必要です。'}</p>
    ${password('current', '現在のパスコード', false)}
    <div class="grid"><button type="button" class="light">中止</button>
      <button type="submit">${enabling ? '本人確認' : 'オフにする'}</button></div></form>`;
  return new Promise(resolve => {
    const form = dialog.querySelector('form');
    const next = form.querySelector('[type=submit]');
    const text = form.querySelector('p');
    let key, registration;
    const timer = setTimeout(() => finish('timeout'), 120000);
    function finish(status) {
      if (signal.aborted) return;
      controller.abort();
      clearTimeout(timer);
      key = registration = null;
      document.removeEventListener('visibilitychange', hide);
      dialog.oncancel = null;
      dialog.close();
      dialog.replaceChildren();
      resolve(status);
    }
    function hide() {
      if (document.hidden) finish('interrupted');
    }
    document.addEventListener('visibilitychange', hide);
    dialog.oncancel = () => finish('cancel');
    form.querySelector('[type=button]').onclick = dialog.oncancel;
    form.onsubmit = async event => {
      event.preventDefault();
      if (next.disabled || signal.aborted) return;
      next.disabled = true;
      try {
        if (!key) {
          const verification = verify(form.elements.current.value);
          form.reset();
          const confirmed = await verification;
          if (signal.aborted) return;
          key = confirmed;
          if (enabling) {
            form.querySelector('label').remove();
            text.textContent = '① このサイト用のパスキーを作成します。端末の案内に従ってください。';
            next.textContent = '作成する';
            return;
          }
        } else if (!registration) {
          const created = await create(signal);
          if (signal.aborted) return;
          registration = created;
          text.textContent = '② もう一度本人確認し、保存した記録を復号できるか試します。成功した場合のみオンになります。';
          next.textContent = '復号を確認';
          return;
        }
        await save(registration, key, signal);
        finish('success');
      } catch (error) {
        if (!key) finish('denied');
        else if (error.name === 'NotSupportedError' && error.message === 'PRF') finish('no-prf');
        else if (error.name === 'NotAllowedError') finish('not-allowed');
        else finish('failed');
      } finally {
        next.disabled = false;
      }
    };
    dialog.showModal();
  });
}

export function askSecret(creating) {
  const dialog = document.querySelector('dialog');
  dialog.innerHTML = `<form autocomplete="off">
    <h2>${creating ? 'バックアップを暗号化' : 'バックアップを復元'}</h2>
    <p>${creating ? 'このファイル専用の合言葉を別の場所に保管してください。忘れると復元できません。' : '出力時に設定した合言葉を入力してください。'}</p>
    ${creating ? password('current', '本人確認用のパスコード', false) : ''}
    ${password('secret', 'バックアップの合言葉', creating)}
    ${creating ? `<small>${rule}</small>${password('repeat', 'もう一度入力', true)}` : ''}
    <p role="alert"></p><div class="grid">
      <button type="button" class="light">中止</button>
      <button type="submit">${creating ? '暗号化して出力' : '内容を確認'}</button>
    </div></form>`;
  return new Promise(resolve => {
    const form = dialog.querySelector('form');
    function finish(value) {
      dialog.oncancel = null;
      dialog.close();
      dialog.replaceChildren();
      resolve(value);
    }
    dialog.oncancel = () => finish(null);
    form.querySelector('[type=button]').onclick = () => finish(null);
    form.onsubmit = event => {
      event.preventDefault();
      try {
        const secret = check(form, creating);
        if (creating && form.elements.current.value === secret) {
          throw Error('パスコードとは異なる合言葉を使用してください。');
        }
        finish(creating ? { secret, current: form.elements.current.value } : secret);
      } catch (e) {
        form.querySelector('[role=alert]').textContent = e.message;
      }
    };
    dialog.showModal();
  });
}

// バックグラウンド中はタイマーが止まり得るため、復帰時と操作直前にも時刻を照合する。
export function lockControl(lock) {
  let deadline = 0;
  let away = 0;
  let timer;
  function schedule() {
    clearTimeout(timer);
    if (deadline) timer = setTimeout(expired, Math.max(0, (away || deadline) - Date.now()));
  }
  function expired() {
    if (!deadline) return false;
    if (Date.now() >= (away || deadline)) {
      lock();
      return true;
    }
    schedule();
    return false;
  }
  function start() {
    deadline = Date.now() + lockAfter;
    away = 0;
    schedule();
  }
  for (const name of ['pointerdown', 'keydown', 'input', 'touchstart', 'click', 'wheel']) {
    document.addEventListener(name, event => {
      if (!deadline || document.hidden || !event.isTrusted) return;
      if (expired()) {
        event.stopImmediatePropagation();
        if (event.cancelable) event.preventDefault();
      } else start();
    }, true);
  }
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('concealed', document.hidden);
    if (document.hidden) {
      if (deadline) away = Math.min(deadline, Date.now() + awayLimit);
      else document.querySelector('#access')?.reset();
    } else {
      expired();
      away = 0;
    }
    schedule();
  });
  window.addEventListener('pagehide', lock);
  window.addEventListener('pageshow', () => {
    document.body.classList.toggle('concealed', document.hidden);
    expired();
  });
  return {
    start,
    stop() {
      deadline = away = 0;
      clearTimeout(timer);
    }
  };
}
