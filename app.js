import { dateKey, validDay, stages, updateJob, schedule } from './model.js';
import { LegacyDataError, StaleWorkspaceError, openWorkspace, commit, getImages, backup, parseBackup } from './storage.js';
import { compress } from './photos.js';
import { home, listView, listing, calendar, nav, heading } from './ui.js';
import { jobView, scheduleForm, customerView, personForm, jobForm, readJob, photoView, photoForm, sheet } from './forms.js';

const view = document.querySelector('#view');
const menu = document.querySelector('nav');
const toast = document.querySelector('#toast');
let data, customers, currentHash, timer;
let displayedDay;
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

function settings() {
  return `${heading('設定')}
    <section><h2>データ管理</h2>
    <p>顧客 ${data.customers.length}人 ／ 案件 ${data.jobs.length}件 ／ 写真 ${data.photos.length}枚</p>
    <p>この端末のブラウザ内に保存します。同期・認証・暗号化はありません。会社の許可と安全確認までは架空データのみ使用してください。</p>
    <p>サイトデータの削除で記録が消えます。バックアップには写真や連絡先も含まれます。共有先にご注意ください。</p>
    <button data-action="backup" ${data.customers.length ? '' : 'disabled'}>バックアップ出力</button>
    <h3>バックアップから復元</h3>
    <p>現在の顧客・案件・写真をすべて置き換えます。0.1 の JSON にも対応しています。</p>
    <label class="btn light">復元ファイルを選択<input type="file" accept=".json,application/json"></label></section>
    <section><h2>ホーム画面に追加</h2>
    <p>iPhone の Safari で共有ボタンから「ホーム画面に追加」を選びます。追加後は起動して通信できる状態で準備を完了してください。</p>
    <small id="offline">オフライン利用：${offlineStatus}</small></section>`;
}

async function showImages(elements) {
  if (!elements.length) return;
  try {
    const blobs = await getImages(elements.map(el => el.dataset.image), data.revision);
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
      window.scrollTo(0, 0);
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

function render() {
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
  menu.hidden = Boolean(view.querySelector('footer'));
  menu.innerHTML = nav(page);
  window.scrollTo(0, 0);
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
    form.oninput = () => { if (page !== 'photos') dirty = true; };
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
      if (!file) return;
      try {
        await run(() => page === 'settings' ? restore(file) : attach(file, job, form));
      } finally {
        input.value = '';
      }
    };
  }
}

function go(route) {
  dirty = false;
  history.replaceState(null, '', '#' + route);
  render();
}

async function run(operation) {
  if (busy) return;
  busy = true;
  view.inert = true;
  try {
    await operation();
  } catch (error) {
    alert(error instanceof StaleWorkspaceError ? error.message :
      '処理に失敗しました。端末の空き容量とブラウザの保存設定をご確認ください。');
  } finally {
    view.inert = busy = false;
  }
}

async function save(changes, destination, images, message = '保存しました') {
  data = await commit({ ...data, ...changes }, data?.revision ?? 0, images);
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
  let blob;
  try {
    blob = await compress(file);
  } catch {
    return alert('画像を読み込めません。JPEG または PNG をお試しください。現調は手入力でも記録できます。');
  }
  await save({ photos: [photo, ...data.photos] }, 'photos/' + job.id, { add: new Map([[photo.id, blob]]) });
}

async function restore(file) {
  let parsed;
  try {
    parsed = await parseBackup(file);
  } catch {
    return alert('復元できないファイルです。空のデータや破損したファイルは使えません。現在のデータは変更していません。');
  }
  const { customers, jobs, photos } = parsed.data;
  const message = data
    ? `復元すると元に戻せません。先にバックアップを保存してください。\n現在　顧客${data.customers.length}人・案件${data.jobs.length}件・写真${data.photos.length}枚`
    : '旧データは変更せず、バックアップから新しい保存領域に復元します。';
  const summary = `復元後　顧客${customers.length}人・案件${jobs.length}件・写真${photos.length}枚`;
  if (confirm([message, summary, data ? 'すべて置き換えますか？' : '復元しますか？'].join('\n'))) {
    await save(parsed.data, 'home', { replace: true, add: parsed.add }, '復元しました');
  }
}

async function action(name, { job, c, photo, photos }) {
  if (name === 'print') window.print();
  if (name === 'backup') {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await backup(data));
    link.download = 'boo-backup-' + dateKey() + '.json';
    document.body.append(link);
    link.click();
    link.remove();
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
  dirty = false;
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

function setOfflineStatus(message) {
  offlineStatus = message;
  const label = document.querySelector('#offline');
  if (label) label.textContent = 'オフライン利用：' + message;
}

async function start() {
  try {
    data = await openWorkspace();
  } catch (error) {
    view.innerHTML = '<section><h1>データを開けません</h1><p>保存領域または旧データの形式を確認してください。旧データは上書きしていません。サイトデータを削除せず、旧版のバックアップを確保してください。</p></section>';
    // IndexedDB に保存済みデータがなく、旧形式の読み取りだけが失敗した場合に限る。
    if (error instanceof LegacyDataError) {
      view.querySelector('section').insertAdjacentHTML('beforeend',
        '<label class="btn light">バックアップから復元<input type="file" accept=".json,application/json"></label>');
      const input = view.querySelector('input');
      input.onchange = async () => {
        const file = input.files[0];
        if (file) await run(() => restore(file));
        input.value = '';
      };
    }
    return;
  }
  customers = new Map(data.customers.map(c => [c.id, c]));
  render();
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
        setOfflineStatus(event.data === '0.2.2' && !registration.waiting ? '準備完了' : updateMessage);
      };
      worker.postMessage('check-offline', [channel.port2]);
    };
    const watch = () => registration.installing?.addEventListener('statechange', check);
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
