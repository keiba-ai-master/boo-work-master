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
export function gate(view, mode, enter) {
  const creating = mode !== 'unlock';
  const migrating = mode === 'migrate';
  view.innerHTML = `<section class="gate">
    <div class="lockMark"><svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 1 1 10 0v3M12 15v2"/>
    </svg></div>
    <h1>${creating ? 'パスコードを設定' : 'ロックを解除'}</h1>
    <p>${creating ? 'この端末の記録と写真を暗号化します。パスコードは再発行できません。' : 'この端末で設定したパスコードを入力してください。'}</p>
    ${migrating ? '<p class="warning">旧版のすべての画面を閉じ、バックアップを確保してください。旧データを暗号化し、確認後に元の平文を取り除きます。</p>' : ''}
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
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (Date.now() < retryAt) {
      error.textContent = `あと${Math.ceil((retryAt - Date.now()) / 1000)}秒お待ちください。`;
      return;
    }
    let secret;
    try {
      secret = check(form, creating);
    } catch (e) {
      error.textContent = e.message;
      return;
    }
    submit.disabled = true;
    error.textContent = creating ? '暗号化しています。画面を閉じないでください。' : '確認しています…';
    form.reset();
    try {
      await enter(secret);
      failures = retryAt = 0;
    } catch {
      if (!creating) {
        failures++;
        if (failures >= 3) retryAt = Date.now() + Math.min(60, 2 ** (failures - 3)) * 1000;
      }
      error.textContent = creating ? '移行できません。旧版の写真・空き容量を確認してください。サイトデータは削除しないでください。' :
        '解除できません。パスコードまたは保存データを確認してください。';
      submit.disabled = false;
    }
  };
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
