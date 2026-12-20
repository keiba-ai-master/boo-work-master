import { validSecret } from './crypto.js';

const rule = '12文字以上、5種類以上の文字を使ってください。推測されにくい長いフレーズを推奨します。';
const lockAfter = 5 * 60 * 1000;
const awayLimit = 30 * 1000;

function password(name, label, creating) {
  return `<div class="secretField"><label>${label}
    <input type="password" name="${name}" autocomplete="off" autocapitalize="none"
      autocorrect="off" spellcheck="false" required maxlength="256" ${creating ? 'minlength="12"' : ''}>
  </label><button type="button" class="light reveal" aria-label="${label}を表示"
    aria-pressed="false">表示</button></div>`;
}

// 入力値をコピーせず、その欄だけ一時的に表示する。送信・離席・画面遷移で再び隠す。
const hideTimers = new WeakMap();
function mask(field) {
  clearTimeout(hideTimers.get(field));
  field.querySelector('input').type = 'password';
  const button = field.querySelector('.reveal');
  button.textContent = '表示';
  button.setAttribute('aria-pressed', 'false');
}
function concealSecrets() {
  document.querySelectorAll('.secretField').forEach(mask);
}
document.addEventListener('click', event => {
  const button = event.target.closest('.reveal');
  if (!button || document.hidden) return;
  const field = button.closest('.secretField');
  const input = field.querySelector('input');
  const show = input.type === 'password';
  concealSecrets();
  if (show) {
    input.type = 'text';
    button.textContent = '隠す';
    button.setAttribute('aria-pressed', 'true');
    hideTimers.set(field, setTimeout(() => mask(field), 15000));
  }
});
for (const event of ['reset', 'submit', 'invalid']) document.addEventListener(event, concealSecrets, true);
window.addEventListener('pagehide', concealSecrets);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) concealSecrets();
});

function check(form, creating) {
  const secret = form.elements.secret.value;
  if (creating && !validSecret(secret)) throw Error(rule);
  if (creating && secret !== form.elements.repeat.value) throw Error('確認用の入力と一致しません。');
  return secret;
}

let failures = 0;
let retryAt = 0;
export function gate(view, mode, enter, available, reset) {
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
    <small>画面を離れるとすぐに内容を隠し、30秒でロックします。5分間の無操作ロックは設定で選べます。</small>
    ${creating ? '' : '<button id="forgot" type="button">パスコードを忘れた場合</button>'}
  </section>`;
  const form = view.querySelector('#access');
  const error = form.querySelector('[role=alert]');
  const submit = form.querySelector('[type=submit]');
  const forgot = view.querySelector('#forgot');
  const biometric = view.querySelector('#passkeyUnlock');
  if (forgot) forgot.onclick = async () => {
    if (submit.disabled || forgot.disabled) return;
    form.reset();
    forgot.disabled = submit.disabled = biometric.disabled = true;
    try {
      await reset();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      forgot.disabled = submit.disabled = biometric.disabled = false;
    }
  };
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

export function confirmReset() {
  const dialog = document.querySelector('dialog');
  dialog.innerHTML = `<form autocomplete="off" class="resetFlow">
    <small>初期化の確認　1 / 2</small>
    <h2>パスコードを忘れた場合</h2>
    <p>登録済みの Face ID などで開ける場合は中止してください。いつものブラウザやホーム画面のアイコンも確認してください。</p>
    <p class="warning">初期化すると、この保存領域の顧客・案件・写真・下書き・旧原本・設定・パスキー連携がすべて消えます。元には戻せません。</p>
    <p>パスコードは再発行できません。復元には保存済みの暗号化ファイルと合言葉が必要です。端末のパスキー自体は残ります。</p>
    <div class="grid"><button type="button" class="light cancel" autofocus>中止</button>
    <button type="button" class="danger" id="continueReset">初期化に進む</button></div>
  </form>`;
  return new Promise(resolve => {
    const form = dialog.querySelector('form');
    function finish(value) {
      document.removeEventListener('visibilitychange', hide);
      form.reset();
      dialog.oncancel = null;
      dialog.close();
      dialog.replaceChildren();
      resolve(value);
    }
    function hide() {
      if (document.hidden) finish(null);
    }
    document.addEventListener('visibilitychange', hide);
    dialog.oncancel = () => finish(null);
    form.onsubmit = event => event.preventDefault();
    form.querySelector('.cancel').onclick = dialog.oncancel;
    form.querySelector('#continueReset').onclick = () => {
      form.innerHTML = `<small>最終確認　2 / 2</small>
        <h2>すべて消して新しく始めますか？</h2>
        <p class="warning">この保存領域の記録や写真は完全に置き換わります。新しいパスコードで以前の記録を読むことはできません。</p>
        ${password('secret', '新しいパスコード', true)}
        <small>${rule}</small>${password('repeat', 'もう一度入力', true)}
        <label>確認のため「初期化」と入力<input name="erase" autocomplete="off" required></label>
        <p role="alert"></p>
        <div class="grid"><button type="button" class="light cancel">中止</button>
        <button type="button" class="erase" disabled>全データを消して初期化</button></div>`;
      dialog.scrollTop = 0;
      form.querySelector('.cancel').onclick = dialog.oncancel;
      const erase = form.querySelector('.erase');
      form.oninput = () => { erase.disabled = form.elements.erase.value !== '初期化'; };
      erase.onclick = () => {
        if (document.hidden || form.elements.erase.value !== '初期化') return;
        concealSecrets();
        try {
          finish(check(form, true));
        } catch (error) {
          form.querySelector('[role=alert]').textContent = error.message;
        }
      };
    };
    dialog.showModal();
  });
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
    <div class="grid"><button type="button" class="light cancel">中止</button>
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
      form.reset();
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
    form.querySelector('.cancel').onclick = dialog.oncancel;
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
            form.querySelector('.secretField').remove();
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
    <h2>${creating ? '暗号化して保存' : 'ファイルの内容を確認'}</h2>
    <p>${creating ? '現在のパスコードで本人確認し、ファイル専用の合言葉を決めます。合言葉は別に保管してください。' : '出力時の合言葉を入力してください。件数を確認するだけで中止できます。'}</p>
    ${creating ? password('current', '本人確認用のパスコード', false) : ''}
    ${password('secret', 'バックアップの合言葉', creating)}
    ${creating ? `<small>${rule}</small>${password('repeat', 'もう一度入力', true)}` : ''}
    ${creating ? '' : '<button type="button" class="light verifyOnly">復元せずに確認</button>'}
    <p role="alert"></p><div class="grid">
      <button type="button" class="light cancel">中止</button>
      <button type="submit">${creating ? '暗号化して出力' : '復元に進む'}</button>
    </div></form>`;
  return new Promise(resolve => {
    const form = dialog.querySelector('form');
    function finish(value) {
      form.reset();
      dialog.oncancel = null;
      dialog.close();
      dialog.replaceChildren();
      resolve(value);
    }
    dialog.oncancel = () => finish(null);
    form.querySelector('.cancel').onclick = () => finish(null);
    if (!creating) form.querySelector('.verifyOnly').onclick = () => {
      if (form.reportValidity()) finish({ secret: check(form, false), checkOnly: true });
    };
    form.onsubmit = event => {
      event.preventDefault();
      try {
        const secret = check(form, creating);
        if (creating && form.elements.current.value === secret) {
          throw Error('パスコードとは異なる合言葉を使用してください。');
        }
        finish(creating ? { secret, current: form.elements.current.value } : { secret });
      } catch (e) {
        form.querySelector('[role=alert]').textContent = e.message;
      }
    };
    dialog.showModal();
  });
}

// バックグラウンド中はタイマーが止まり得るため、復帰時と操作直前にも時刻を照合する。
export function lockControl(lock) {
  let active = false;
  let idle = false;
  let deadline = 0;
  let away = 0;
  let timer;
  function schedule() {
    clearTimeout(timer);
    const due = away || deadline;
    if (active && due) timer = setTimeout(expired, Math.max(0, due - Date.now()));
  }
  function expired() {
    if (!active || !(away || deadline)) return false;
    if (Date.now() >= (away || deadline)) {
      lock();
      return true;
    }
    schedule();
    return false;
  }
  function start(enabled = idle) {
    active = true;
    idle = enabled;
    deadline = idle ? Date.now() + lockAfter : 0;
    away = 0;
    schedule();
  }
  for (const name of ['pointerdown', 'keydown', 'input', 'touchstart', 'click', 'wheel']) {
    document.addEventListener(name, event => {
      if (!active || document.hidden || !event.isTrusted) return;
      if (expired()) {
        event.stopImmediatePropagation();
        if (event.cancelable) event.preventDefault();
      } else start();
    }, true);
  }
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('concealed', document.hidden);
    if (document.hidden) {
      if (active) away = Math.min(away || Infinity, deadline || Infinity, Date.now() + awayLimit);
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
      active = idle = false;
      deadline = away = 0;
      clearTimeout(timer);
    }
  };
}
