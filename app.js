import { dateKey, validDay, stages, updateJob, schedule } from './model.js';
import {
  LegacyDataError, StaleWorkspaceError, openWorkspace, initialize, unlock, reconcileLegacy, hasArchive,
  passkeyRecord, verifyPasscode, unlockWithKey, changePasskey, checkPasskey,
  idleLockEnabled, setIdleLock, replacementBoundary, resetWorkspace,
  commit, getImages, backup, parseBackup, saveDraft, deleteDraft, readDrafts
} from './storage.js';
import { passkeyIssue, createPasskey, usePasskey } from './passkey.js';
import { gate, askSecret, lockControl, setupPasskey, confirmReset } from './security.js';
import { compress } from './photos.js';
import { home, listView, listing, calendar, nav, heading } from './ui.js';
import { jobView, scheduleForm, customerView, personForm, jobForm, readJob, photoView, photoForm, sheet } from './forms.js';

const view = document.querySelector('#view');
const menu = document.querySelector('nav');
const toast = document.querySelector('#toast');
let data, customers, currentHash, timer;
let displayedDay;
let session;
// 正しい鍵でも、確認中に離席や他タブからのロックがあれば表示を許可しない。
let pendingAccess;
let pendingReset;
let pendingRestore;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pendingAccess?.abort();
    pendingReset?.abort();
    pendingRestore?.abort();
  }
});
let archive = false;
let draftId;
let drafts = [];
let draftQueue = Promise.resolve();
const lockButton = document.querySelector('#lock');
const control = lockControl(lock);
const lockChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('boo-work-lock') : null;
if (lockChannel) lockChannel.onmessage = event => {
  if (event.data === 'lock') lock();
};
lockButton.onclick = () => {
  lockChannel?.postMessage('lock');
  lock();
};

let dirty = false;
let busy = false;
let offlineStatus = '準備中（オンラインでの初回読み込みが必要です）';
const imageUrls = [];

function notify(message) {
  clearTimeout(timer);
  toast.textContent = message;
  toast.hidden = false;
  timer = setTimeout(() => toast.hidden = true, 2600);
}

function totals(records) {
  return `顧客 ${records.customers.length}人 ／ 案件 ${records.jobs.length}件 ／ 写真 ${records.photos.length}枚`;
}

function settings() {
  return `${heading('設定')}
    <section class="passkeySettings">
      <div class="row"><h2 id="passkeyTitle">Face ID などで解除</h2>
        <button id="passkeyToggle" role="switch" aria-checked="false" aria-labelledby="passkeyTitle"
          aria-describedby="passkeyStatus" disabled>確認中</button></div>
      <p id="passkeyStatus" role="status">パスキーの対応状況を確認しています。</p>
      <div id="passkeyHelp" hidden>
        <h3>Safari で開く手順</h3>
        <ol>
          <li>下のボタンでリンクをコピーします。</li>
          <li>iPhone の Safari を開き、アドレス欄に貼り付けます。</li>
          <li>「設定」で「Face ID などで解除」をもう一度試します。</li>
        </ol>
        <button type="button" id="copyAppLink" class="light">リンクをコピー</button>
        <p id="copyStatus" role="status"></p>
        <p>Safari でも使えない場合は、アプリのパスコードで解除できます。記録が見えない場合も、元の画面やサイトデータを削除しないでください。</p>
      </div>
      <small>端末の本人確認を使います。Face ID のほか、端末のコードなどが使われる場合があります。
        アプリのパスコードも保管してください。</small>
      <details><summary>登録前に確認</summary>
        <p>PRF 対応のパスキーが必要です。パスキーは iCloud などで同期される場合があります。
        共有端末では登録しないでください。Safari とホーム画面で個別に設定が必要な場合があります。</p>
        <p>オフにした場合や途中で中止した場合も、作成したパスキーが「パスワード」に残ることがあります。</p>
      </details>
    </section>
    <section><div class="row"><h2 id="idleTitle">5分間の無操作でロック</h2>
      <button id="idleToggle" role="switch" data-action="idle" aria-labelledby="idleTitle"
        aria-checked="${session.idle}">${session.idle ? 'オン' : 'オフ'}</button></div>
    <p>オフでも、画面を離れて30秒後と再起動時はロックします。すぐに離れるときは右上の「ロック」を押してください。</p></section>
    <section class="backup"><h2>データ管理</h2>
    <p>${totals(data)}</p>
    <small>記録・写真・下書きは端末内で暗号化されます。サイトデータを消すと失われます。</small>
    <h3>バックアップを保存</h3>
    <p>保存済みの顧客・案件・写真をひとつのファイルにまとめます。下書きは含みません。</p>
    <button data-action="backup" ${data.customers.length ? '' : 'disabled'}>暗号化バックアップ出力</button>
    <small id="backupStatus" role="status">${data.customers.length ? 'パスコードと別の合言葉が必要です。' : '保存する記録がありません。'}</small>
    ${archive ? '<p>移行前の0.1の原本も暗号化して保管しています。</p><button class="light" data-action="archive">旧原本を暗号化して出力</button>' : ''}
    <h3>バックアップを確認・復元</h3>
    <p>ファイルと合言葉で件数を確認できます。復元を確定すると全件を置き換え、下書きも消えます。</p>
    <label class="btn light">暗号化ファイルを選択<input type="file" accept=".json,application/json"></label>
    <details><summary>0.1・0.2 の平文 JSON を取り込む</summary>
    <p>信頼できる旧ファイルのみ選択してください。元ファイルは暗号化されません。</p>
    <label class="btn light">旧ファイルを選択<input data-legacy type="file" accept=".json,application/json"></label></details></section>
    <section><h2>ホーム画面に追加</h2>
    <p>iPhone の Safari で共有ボタンから「ホーム画面に追加」を選びます。追加後は起動して通信できる状態で準備を完了してください。</p>
    <small id="offline">オフライン利用：${offlineStatus}</small></section>`;
}

async function configurePasskey() {
  const toggle = view.querySelector('#passkeyToggle');
  const status = view.querySelector('#passkeyStatus');
  const help = view.querySelector('#passkeyHelp');
  const copyStatus = view.querySelector('#copyStatus');
  view.querySelector('#copyAppLink').onclick = async () => {
    // 認証のクエリや案件 ID を引き継がず、アプリの起点だけを渡す。
    const address = new URL('./', location.href).href;
    try {
      await navigator.clipboard.writeText(address);
      copyStatus.textContent = 'コピーしました。Safari のアドレス欄に貼り付けてください。';
    } catch {
      copyStatus.textContent = '次のリンクを長押ししてコピーしてください。';
      const link = document.createElement('a');
      link.href = link.textContent = address;
      copyStatus.append(link);
    }
  };
  let record;
  let timeout;
  try {
    record = await Promise.race([
      passkeyRecord(),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(Error()), 4000); })
    ]);
  } catch {
    if (!toggle.isConnected) return;
    toggle.disabled = false;
    toggle.removeAttribute('role');
    toggle.removeAttribute('aria-checked');
    toggle.removeAttribute('aria-labelledby');
    toggle.setAttribute('aria-label', 'パスキーの設定を再確認');
    toggle.textContent = '再確認';
    status.textContent = '設定を読み込めません。パスコードはそのまま使えます。';
    toggle.onclick = () => {
      toggle.disabled = true;
      toggle.textContent = '確認中';
      configurePasskey();
    };
    return;
  } finally {
    clearTimeout(timeout);
  }
  if (!toggle.isConnected) return;
  const enabling = !record;
  const issue = passkeyIssue(enabling);
  toggle.disabled = false;
  toggle.removeAttribute('aria-label');
  toggle.setAttribute('aria-labelledby', 'passkeyTitle');
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', String(!enabling));
  toggle.textContent = enabling ? 'オフ' : 'オン';
  help.hidden = true;
  if (enabling && issue) {
    toggle.removeAttribute('role');
    toggle.removeAttribute('aria-checked');
    toggle.removeAttribute('aria-labelledby');
    toggle.setAttribute('aria-label', 'オフ・Safari で開く手順');
    toggle.setAttribute('aria-controls', 'passkeyHelp');
    toggle.setAttribute('aria-expanded', 'false');
    status.textContent = issue + '「オフ」をタップすると Safari で開く手順を表示します。';
    toggle.onclick = () => {
      help.hidden = !help.hidden;
      toggle.setAttribute('aria-expanded', String(!help.hidden));
    };
    return;
  }
  status.textContent = enabling ? '「オフ」をタップしてパスキーを登録します。' :
    issue ? issue + 'アプリのパスコードで解除してください。' : 'この保存領域でパスキーを使用できます。';
  toggle.onclick = () => run(async () => {
    help.hidden = true;
    const active = session;
    const result = await setupPasskey(enabling,
      secret => verifyPasscode(active, secret, enabling), createPasskey,
      async (registration, key, signal) => {
        const enrollment = enabling ? await usePasskey(registration, active.salt, signal, key) : null;
        if (signal.aborted || session !== active) throw new StaleWorkspaceError();
        await changePasskey(active, record?.binding, enrollment, signal);
      });
    if (active !== session) return;
    if (result === 'denied') {
      lock();
      notify('本人確認できませんでした。パスコードで解除してください。');
      return;
    }
    if (result === 'success') {
      lockChannel?.postMessage('lock');
      await configurePasskey();
      if (active === session) notify(enabling ? '復号を確認しました。パスキーはオンです。' : 'パスキーをオフにしました。');
    } else if (result !== 'cancel') {
      const reason = {
        'no-prf': 'このパスキーでは復号に必要な機能（PRF）が使えません。',
        'not-allowed': '端末の認証が中止されたか、この画面で許可されていません。',
        interrupted: '画面を離れたため、登録を中止しました。',
        timeout: '操作がタイムアウトしました。もう一度お試しください。'
      }[result] || '端末の設定とパスキーの対応状況をご確認ください。';
      status.textContent = enabling ? '登録できませんでした。' + reason :
        '設定を変更できません。再読み込みして状態を確認してください。';
      help.hidden = !enabling;
    }
  });
}

async function showImages(elements) {
  if (!elements.length) return;
  try {
    const blobs = await getImages(session, elements.map(el => el.dataset.image));
    for (const [i, element] of elements.entries()) {
      if (!element.isConnected) return;
      if (!blobs[i]) {
        element.alt = '写真が見つかりません';
        continue;
      }
      const url = URL.createObjectURL(blobs[i]);
      imageUrls.push(url);
      element.src = url;
    }
  } catch (error) {
    if (!elements[0].isConnected) return;
    for (const element of elements) element.alt = '写真を読み込めません';
    if (error instanceof StaleWorkspaceError) alert(error.message);
  }
}

function setupEditor(tab) {
  function select(key) {
    for (const panel of view.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== key;
    for (const button of view.querySelectorAll('[data-tab]')) {
      button.setAttribute('aria-pressed', button.dataset.tab === key);
    }
  }
  const buttons = [...view.querySelectorAll('[data-tab]')];
  for (const button of buttons) {
    button.onclick = () => {
      select(button.dataset.tab);
      view.querySelector('.panes').scrollTop = 0;
      if (document.body.classList.contains('typing')) view.querySelector('.tabs').scrollIntoView({ block: 'start' });
    };
  }
  select(buttons.some(b => b.dataset.tab === tab) ? tab : 'basic');
  const form = view.querySelector('form');
  const selector = form.elements.customerId;
  function choose() {
    const c = customers.get(selector.value);
    const fields = form.querySelector('fieldset');
    fields.disabled = fields.hidden = Boolean(c);
    form.querySelector('#existing').textContent = c ? [c.phone, c.address].filter(Boolean).join(' ／ ') : '';
  }
  selector.onchange = choose;
  choose();
  for (const key of Object.keys(schedule)) {
    const time = form.elements[key + 'Time'];
    if (!time) continue;
    const syncRequired = () => { form.elements[key].required = Boolean(time.value); };
    time.oninput = syncRequired;
    syncRequired();
  }
  // 最初の不正な項目が別タブにあってもブラウザの入力ガイドを表示する。
  form.addEventListener('invalid', () => {
    const first = form.querySelector('input:invalid, select:invalid, textarea:invalid');
    if (first) select(first.closest('[data-panel]').dataset.panel);
  }, true);
}

function render(resuming) {
  if (!session) return;
  currentHash = location.hash;
  displayedDay = dateKey();
  const [page, id, tab] = (currentHash.slice(1) || 'home').split('/');
  const job = data.jobs.find(j => j.id === id);
  const c = customers.get(id);
  const photo = data.photos.find(p => p.id === id);
  const photos = data.photos.filter(p => p.jobId === id);
  for (const url of imageUrls.splice(0)) URL.revokeObjectURL(url);
  let html;
  if (page === 'home') html = home(data, customers);
  if (page === 'jobs' || page === 'customers') html = listView(page === 'customers', stages[id]);
  if (page === 'customer' && c) html = customerView(c, data.jobs.filter(j => j.customerId === id));
  if (page === 'person' && (!id || c)) html = personForm(c);
  if (page === 'job' && job) html = jobView(job, customers.get(job.customerId), photos.length);
  if (page === 'sheet' && job) html = sheet(job, customers.get(job.customerId));
  if (page === 'new' && (!id || c)) html = jobForm({}, data.customers, id);
  if (page === 'edit' && job) html = jobForm(job, data.customers);
  if (page === 'photos' && job) html = photoView(job, customers.get(job.customerId), photos);
  if (page === 'photo' && photo) html = photoForm(photo);
  if (page === 'schedule' && validDay(id) && data.jobs.length) html = scheduleForm(id, data.jobs, customers);
  if (page === 'calendar') {
    html = calendar(data, customers, validDay(id) || id === 'all' ? id : dateKey());
  }
  if (page === 'settings') html = settings();
  if (!html) return go('home');
  view.innerHTML = html;
  if (page === 'settings') configurePasskey().catch(() => {
    const label = view.querySelector('#passkeyStatus');
    if (label) label.textContent = '状態を確認できません。パスコードをお使いください。';
  });
  if (drafts.length && !view.querySelector('form') && page !== 'sheet') showDrafts();
  menu.hidden = Boolean(view.querySelector('footer'));
  menu.innerHTML = nav(page);
  view.scrollTop = 0;
  showImages([...view.querySelectorAll('[data-image]')]);
  const search = view.querySelector('#q');
  if (search) {
    const stage = view.querySelector('#stage');
    function filter() {
      view.querySelector('#list').innerHTML = listing(data, customers, search.value, stage?.value, page === 'customers');
    }
    search.oninput = filter;
    if (stage) stage.onchange = filter;
    filter();
  }
  if (page === 'new' || page === 'edit') setupEditor(tab);
  const form = view.querySelector('form');
  if (form) {
    for (const button of form.querySelectorAll('.dateButtons button')) {
      button.onclick = () => {
        const group = button.closest('.dateGroup');
        const date = group.querySelector('input[type=date]');
        const time = group.querySelector('input[type=time]');
        if (button.dataset.day !== undefined) {
          const today = new Date();
          today.setDate(today.getDate() + Number(button.dataset.day));
          date.value = dateKey(today);
        } else {
          if (button.dataset.clear === 'date') date.value = '';
          if (time) {
            time.value = '';
            time.oninput?.();
          }
        }
        remember(form);
      };
    }
    if (resuming) populate(form, resuming);
    form.oninput = form.onchange = event => {
      if (event.target.type !== 'file') remember(form);
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (page !== 'photos') run(() => submit(page, form, { job, c, photo }));
    };
  }
  for (const button of view.querySelectorAll('[data-action]')) {
    button.onclick = () => run(() => action(button.dataset.action, { job, c, photo, photos }));
  }
  for (const input of view.querySelectorAll('input[type=file]')) {
    input.onchange = async () => {
      const file = input.files[0];
      if (!file || !input.isConnected || !session) return;
      try {
        await run(() => page === 'settings' ? restore(file, input.hasAttribute('data-legacy')) : attach(file, job, form));
      } finally {
        input.value = '';
      }
    };
  }
}

function go(route) {
  dirty = false;
  draftId = undefined;
  history.replaceState(null, '', '#' + route);
  render();
}

async function run(operation) {
  if (busy || !session) return;
  const current = session;
  busy = true;
  view.inert = true;
  try {
    await operation();
  } catch (error) {
    if (current !== session) return;
    alert(error instanceof StaleWorkspaceError ? error.message :
      '処理に失敗しました。端末の空き容量とブラウザの保存設定をご確認ください。');
  } finally {
    if (current === session) view.inert = busy = false;
  }
}

async function save(changes, destination, images, message = '保存しました') {
  const active = session;
  const id = draftId;
  await draftQueue;
  if (!active || active !== session) return;
  const saved = await commit(active, { ...data, ...changes }, images, id);
  if (active !== session) return;
  data = active.data = saved;
  drafts = images?.replace ? [] : drafts.filter(d => d.id !== id);
  customers = new Map(data.customers.map(c => [c.id, c]));
  go(destination);
  notify(message);
}

function submit(page, form, { job, c, photo }) {
  if (page === 'schedule') {
    const { jobId, kind, day, time } = Object.fromEntries(new FormData(form));
    const target = data.jobs.find(j => j.id === jobId);
    const previous = [target[kind], target[kind + 'Time']].filter(Boolean).join(' ');
    if (previous && !confirm(`${schedule[kind]}の予定（${previous}）を変更しますか？`)) return;
    const updated = updateJob(target, { [kind]: day, [kind + 'Time']: time });
    return save({ jobs: [updated, ...data.jobs.filter(j => j !== target)] }, 'calendar/' + day);
  }
  if (page === 'person') {
    const person = { ...c, id: c?.id || crypto.randomUUID(), ...Object.fromEntries(new FormData(form)) };
    return save({ customers: [person, ...data.customers.filter(item => item.id !== person.id)] }, 'customer/' + person.id);
  }
  if (page === 'photo') {
    const fields = Object.fromEntries(new FormData(form));
    return save({ photos: data.photos.map(p => p === photo ? { ...p, ...fields } : p) }, 'photos/' + photo.jobId);
  }
  const { fields, customer } = readJob(form);
  const updated = updateJob(page === 'new' ? {} : job, fields);
  return save({
    customers: customer ? [customer, ...data.customers] : data.customers,
    jobs: [updated, ...data.jobs.filter(j => j.id !== updated.id)]
  }, 'job/' + updated.id);
}

async function attach(file, job, form) {
  const photo = {
    id: crypto.randomUUID(), jobId: job.id, at: new Date().toISOString(),
    category: form.elements.category.value, note: form.elements.note.value
  };
  const active = session;
  let blob;
  try {
    blob = await compress(file);
  } catch {
    if (active !== session) return;
    return alert('画像を読み込めません。JPEG または PNG をお試しください。現調は手入力でも記録できます。');
  }
  if (active !== session) return;
  await save({ photos: [photo, ...data.photos] }, 'photos/' + job.id, { add: new Map([[photo.id, blob]]) });
}

async function restore(file, legacy) {
  const active = session;
  const boundary = await replacementBoundary(active);
  if (active !== session || document.hidden) return;
  const choice = legacy ? { secret: null } : await askSecret(false);
  if (!choice || active !== session || document.hidden) return;
  const attempt = new AbortController();
  pendingRestore = attempt;
  const status = view.querySelector('#backupStatus');
  const summary = status.textContent;
  status.textContent = 'ファイルと写真を確認しています…';
  try {
    let parsed;
    try {
      parsed = await parseBackup(file, choice.secret);
    } catch {
      if (active === session && !attempt.signal.aborted) {
        alert('復元できないファイルです。合言葉・形式・破損の有無を確認してください。現在のデータは変更していません。');
      }
      return;
    }
    if (active !== session || attempt.signal.aborted) return;
    const target = totals(parsed.data);
    if (choice.checkOnly) return alert(`ファイルを確認しました。\n${target}\n端末のデータは変更していません。`);
    const message = [legacy ? '旧版のファイルから復元' : '暗号化バックアップから復元',
      '現在　' + totals(data), '復元後　' + target,
      `下書き${boundary.count}件も消えます。元に戻せません。すべて置き換えますか？`];
    if (!confirm(message.join('\n')) || active !== session || attempt.signal.aborted) return;
    status.textContent = '暗号化して復元しています…';
    await save(parsed.data, 'home', { replace: boundary, add: parsed.add, signal: attempt.signal }, '復元しました');
    if (active === session) lockChannel?.postMessage('lock');
  } finally {
    if (pendingRestore === attempt) pendingRestore = undefined;
    status.textContent = summary;
  }
}

async function action(name, { job, c, photo, photos }) {
  if (name === 'idle') {
    const active = session;
    const enabled = !active.idle;
    await setIdleLock(active, enabled);
    if (session !== active) return;
    active.idle = enabled;
    if (!document.hidden) control.start(enabled);
    else lock();
    lockChannel?.postMessage('lock');
    const toggle = view.querySelector('#idleToggle');
    if (toggle) {
      toggle.textContent = enabled ? 'オン' : 'オフ';
      toggle.setAttribute('aria-checked', String(enabled));
    }
    return;
  }
  if (name === 'print') window.print();
  if (name === 'backup' || name === 'archive') {
    const active = session;
    const credentials = await askSecret(true);
    if (!credentials || active !== session) return;
    try {
      await verifyPasscode(active, credentials.current, false);
    } catch {
      if (active === session) {
        lock();
        notify('本人確認に失敗したためロックしました。');
      }
      return;
    }
    if (active !== session) return;
    const status = view.querySelector('#backupStatus');
    status.textContent = '暗号化しています…';
    let blob;
    try {
      blob = await backup(active, credentials.secret, name === 'archive');
    } catch (error) {
      status.textContent = '保存できませんでした。';
      throw error;
    }
    if (active !== session) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    const time = new Date().toTimeString().slice(0, 8).replaceAll(':', '');
    link.download = (name === 'archive' ? 'boo-backup-old-' : 'boo-backup-') + dateKey() + '-' + time + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    status.textContent = `「ファイル」で ${link.download} の保存を確認してください。`;
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  if (name === 'removeCustomer' && !data.jobs.some(j => j.customerId === c.id) && confirm('この顧客を削除しますか？')) {
    return save({ customers: data.customers.filter(item => item !== c) }, 'customers', {}, '削除しました');
  }
  if (name === 'removeJob' && confirm(`この案件と写真${photos.length}枚を削除しますか？ 顧客は残ります。`)) {
    return save({
      jobs: data.jobs.filter(j => j !== job), photos: data.photos.filter(p => p.jobId !== job.id)
    }, 'jobs', { remove: photos.map(p => p.id) }, '削除しました');
  }
  if (name === 'removePhoto' && confirm('この写真を削除しますか？')) {
    return save({ photos: data.photos.filter(p => p !== photo) }, 'photos/' + photo.jobId, { remove: [photo.id] }, '削除しました');
  }
}

window.addEventListener('hashchange', () => {
  if (!data || currentHash === location.hash) return;
  if (busy || (dirty && !confirm('保存していない変更を破棄しますか？'))) {
    history.replaceState(null, '', currentHash || '#home');
    return;
  }
  discardCurrent();
  render();
});
window.addEventListener('beforeunload', e => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
});

// 日をまたいでホームに戻ったときは、今日の予定と期限超過を再集計する。
document.addEventListener('visibilitychange', () => {
  if (data && !busy && !document.hidden && displayedDay !== dateKey() &&
      ['', '#home', '#calendar'].includes(currentHash)) render();
});

// ソフトキーボードが表示される間は固定要素を通常の文書フローに戻す。
function adjustViewport() {
  const viewport = window.visualViewport;
  const typing = Boolean(viewport && viewport.scale === 1 && window.innerHeight - viewport.height > 100);
  document.body.classList.toggle('typing', typing);
  if (typing) document.documentElement.style.setProperty('--visible', viewport.height + 'px');
  else document.documentElement.style.removeProperty('--visible');
}
window.visualViewport?.addEventListener('resize', adjustViewport);
adjustViewport();

function setOfflineStatus(message) {
  offlineStatus = message;
  const label = document.querySelector('#offline');
  if (label) label.textContent = 'オフライン利用：' + message;
}

function remember(form) {
  if (!session || !form.isConnected) return;
  dirty = true;
  draftId ||= crypto.randomUUID();
  const active = session;
  const id = draftId;
  const fields = {};
  for (const el of form.elements) {
    if (el.name && !['file', 'password'].includes(el.type)) fields[el.name] = el.value;
  }
  const snapshot = {
    revision: data.revision, route: currentHash, fields,
    tab: form.querySelector('[aria-pressed=true]')?.dataset.tab, at: Date.now()
  };
  const label = form.querySelector('[data-draft-status]');
  if (label) label.textContent = '下書きを保存中…';
  draftQueue = draftQueue.then(() => saveDraft(active, id, snapshot)).then(() => {
    if (label?.isConnected) label.textContent = '下書き保存済み';
  }).catch(() => {
    if (label?.isConnected) label.textContent = '下書き保存失敗';
    if (active === session) notify('下書きを保存できません。入力内容を確認してください。');
  });
}

function populate(form, draft) {
  for (const el of form.elements) {
    if (el.name && Object.hasOwn(draft.fields, el.name) && !['password', 'file'].includes(el.type)) {
      el.value = draft.fields[el.name];
    }
  }
  form.elements.customerId?.onchange?.();
  for (const el of form.querySelectorAll('input[type=time]')) el.oninput?.();
  if (draft.tab) {
    const selected = [...form.querySelectorAll('[data-tab]')].find(el => el.dataset.tab === draft.tab);
    selected?.click();
  }
  dirty = true;
  draftId = draft.id;
}

function discardCurrent() {
  if (draftId && session) {
    const id = draftId;
    const active = session;
    drafts = drafts.filter(d => d.id !== id);
    draftQueue = draftQueue.then(() => deleteDraft(active, id)).catch(() => {
      if (active === session) notify('下書きの削除に失敗しました。');
    });
  }
  dirty = false;
  draftId = undefined;
}

function showDrafts() {
  const list = document.createElement('section');
  list.innerHTML = '<h2>入力途中の下書き</h2><small>正式に記録するには再開後に保存してください。</small>';
  for (const draft of drafts) {
    const row = document.createElement('div');
    const sameRevision = draft.revision === data.revision;
    row.innerHTML = `<p>${new Date(draft.at).toLocaleString('ja-JP')}</p>
      <div class="grid"><button>入力を再開</button><button class="light">破棄</button></div>`;
    if (sameRevision) {
      row.querySelector('button').onclick = () => {
        history.replaceState(null, '', draft.route);
        render(draft);
      };
    } else {
      row.querySelector('button').remove();
      const details = document.createElement('details');
      details.innerHTML = '<summary>保存後に別の変更あり · 内容を確認</summary>';
      const text = document.createElement('p');
      text.textContent = Object.values(draft.fields).filter(Boolean).join(' ／ ');
      details.append(text);
      row.prepend(details);
    }
    row.querySelector('.light').onclick = () => run(async () => {
      if (!confirm('この下書きを破棄しますか？')) return;
      const active = session;
      await deleteDraft(active, draft.id);
      if (active !== session) return;
      drafts = drafts.filter(d => d.id !== draft.id);
      render();
    });
    list.append(row);
  }
  view.prepend(list);
}

function lock() {
  pendingRestore?.abort();
  pendingReset?.abort();
  document.querySelector('dialog').oncancel?.();
  if (!session) {
    pendingAccess?.abort();
    document.querySelector('#access')?.reset();
    return;
  }
  session.locked = true;
  control.stop();
  session = data = customers = draftId = undefined;
  drafts = [];
  busy = dirty = view.inert = false;
  menu.hidden = lockButton.hidden = toast.hidden = true;
  menu.replaceChildren();
  for (const url of imageUrls.splice(0)) URL.revokeObjectURL(url);
  view.replaceChildren();
  presentGate('unlock');
  history.replaceState(null, '', '#home');
}

async function resetLocked() {
  if (window.top !== window.self) throw Error('初期化には Safari またはホーム画面から直接開いてください。');
  if (session || pendingAccess || pendingReset || document.hidden) return;
  const attempt = new AbortController();
  pendingReset = attempt;
  try {
    await draftQueue;
    const boundary = await replacementBoundary();
    if (attempt.signal.aborted) return;
    const secret = await confirmReset();
    if (!secret || attempt.signal.aborted || session || document.hidden) return;
    await resetWorkspace(boundary, secret, attempt.signal);
  } catch (error) {
    if (error instanceof LegacyDataError) throw Error('旧版の未移行データがあるため中止しました。サイトデータは削除しないでください。');
    if (error instanceof StaleWorkspaceError) throw error;
    throw Error('初期化に失敗しました。再読み込みして保存状態をご確認ください。');
  } finally {
    pendingReset = undefined;
  }
  lockChannel?.postMessage('lock');
  history.replaceState(null, '', '#home');
  presentGate('unlock');
  notify('初期化しました。新しいパスコードで解除してください。');
}

function presentGate(mode, recovery) {
  view.scrollTop = 0;
  gate(view, mode, async (secret, record) => {
    if (document.hidden || pendingReset) throw Error();
    const attempt = new AbortController();
    pendingAccess = attempt;
    let active;
    try {
      const result = record && await usePasskey(record.binding, record.salt, attempt.signal);
      await draftQueue;
      if (attempt.signal.aborted) throw Error();
      if (result) active = await unlockWithKey(result.key);
      else active = mode === 'unlock' ? await unlock(secret) : await initialize(secret, recovery);
    } catch (error) {
      pendingAccess = undefined;
      if (!(error instanceof LegacyDataError)) throw error;
      view.innerHTML = `<section><h1>データを開けません</h1>
        <p>旧データは変更していません。正常な旧版 JSON があれば選択し、再度パスコードを設定してください。</p>
        <label class="btn light">旧版のファイルから復元<input type="file" accept=".json,application/json"></label></section>`;
      const input = view.querySelector('input');
      input.onchange = async () => {
        if (!input.files.length) return;
        try {
          const parsed = await parseBackup(input.files[0], null);
          if (input.isConnected && !document.hidden && confirm('このファイルから復旧しますか？')) presentGate('create', parsed);
        } catch {
          alert('復元できないファイルです。');
        } finally {
          input.value = '';
        }
      };
      return;
    }
    const cleaned = await reconcileLegacy(active).catch(() => false);
    const archived = await hasArchive().catch(() => false);
    active.idle = await idleLockEnabled(active).catch(() => true);
    const pending = await readDrafts(active).catch(() => {
      alert('下書きを開けませんでした。保存済みの記録を確認してください。');
      return [];
    });
    try {
      if (record) await checkPasskey(record.binding);
      // 認証中に他の画面が初期化・復元した場合は、古い鍵や表示内容を引き継がない。
      await getImages(active, []);
    } finally {
      pendingAccess = undefined;
    }
    if (attempt.signal.aborted || document.hidden) {
      presentGate('unlock');
      return;
    }
    archive = archived;
    session = active;
    data = session.data;
    drafts = pending;
    customers = new Map(data.customers.map(c => [c.id, c]));
    lockButton.hidden = false;
    control.start(active.idle);
    if (drafts.length) history.replaceState(null, '', '#home');
    render();
    if (!cleaned) alert('旧版の平文が残っています。旧画面を閉じてバックアップと保存領域を確認してください。');
  }, () => passkeyIssue() ? Promise.resolve(null) : passkeyRecord(), resetLocked);
}

async function start() {
  try {
    if (!window.isSecureContext || !crypto.subtle) throw Error();
    presentGate(await openWorkspace());
  } catch {
    view.innerHTML = '<section><h1>保存領域を開けません</h1><p>HTTPS 接続とブラウザの保存設定を確認してください。サイトデータを削除しないでください。</p></section>';
  }
}

async function setupOffline() {
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    // 旧版の worker でも ready は解決する。現在の版とキャッシュ内容を照合する。
    const updateMessage = '更新中です。通信できる状態ですべての画面を閉じ、再起動してください。';
    const check = () => {
      if (registration.waiting) return setOfflineStatus(updateMessage);
      const worker = registration.active;
      if (!worker || worker.state !== 'activated') return;
      const channel = new MessageChannel();
      const timeout = setTimeout(() => {
        channel.port1.close();
        setOfflineStatus(updateMessage);
      }, 4000);
      channel.port1.onmessage = event => {
        clearTimeout(timeout);
        channel.port1.close();
        setOfflineStatus(event.data === '0.3.4' && !registration.waiting ? '準備完了' : updateMessage);
      };
      worker.postMessage('check-offline', [channel.port2]);
    };
    const watch = () => {
      const installing = registration.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'redundant' && !registration.active) {
          setOfflineStatus('準備できません。オンラインでログイン状態を確認して再読み込みしてください。');
        } else check();
      });
    };
    registration.addEventListener('updatefound', watch);
    navigator.serviceWorker.addEventListener('controllerchange', check);
    watch();
    check();
  } catch {
    setOfflineStatus('利用できません。通信環境と HTTPS 接続をご確認ください。');
  }
}
start();
setupOffline();
