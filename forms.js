import { categories, checks, schedule, stages, statuses, surveyGroups } from './model.js';
import { back, esc, field, heading, icon, jobName, jobRow, options } from './ui.js';

function saveBar(cancel) {
  return `<footer><div><a href="#${cancel}">キャンセル</a><small data-draft-status aria-live="polite"></small></div><button type="submit">${icon('check')}保存</button></footer>`;
}

function customerFields(c) {
  return `${field(c, 'name', '氏名（必須）', 'text', 'required pattern=".*\\S.*"')}
    ${field(c, 'phone', '電話番号', 'tel', 'inputmode="tel"')}${field(c, 'address', '住所')}${field(c, 'memo', '顧客メモ', 'textarea')}`;
}

function values(entries) {
  return `<dl>${entries.map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${esc(value || '要確認')}</dd></div>`).join('')}</dl>`;
}

export function customerView(c, jobs) {
  return `${back('customers', '顧客台帳')}<section>
    <div class="row"><h1>${esc(c.name || '氏名未登録')}</h1><a href="#person/${c.id}">編集</a></div>
    ${values([['電話番号', c.phone], ['住所', c.address], ['顧客メモ', c.memo]])}</section>
    <section><div class="row"><h2>関連案件（${jobs.length}）</h2>
    <a href="#new/${c.id}">${icon('plus')}新規案件</a></div>
    ${jobs.map(j => jobRow(j, c)).join('')}</section>
    ${jobs.length ? '<small>関連案件がある顧客は削除できません。</small>' :
      '<button class="danger" data-action="removeCustomer">顧客を削除</button>'}`;
}

export function personForm(c = {}) {
  return `${heading(c.id ? '顧客を編集' : '顧客登録')}
    <form autocomplete="off"><section>
    ${c.id ? '<p>変更はこの顧客の全案件に反映されます。</p>' : ''}
    ${customerFields(c)}</section>${saveBar(c.id ? 'customer/' + c.id : 'customers')}</form>`;
}

const tabs = { basic: '基本', survey: '現調', progress: '進捗', dates: '予定' };

function surveyForm(job) {
  return `<p>不明な項目は空欄のまま保存してください。施工可否は必ず人が最終確認します。</p>
    ${surveyGroups.map(([group, fields]) => `<section><h2>${group}</h2>
      <div class="grid">${fields.map(([key, label, type]) =>
        field(job, key, label, type, 'placeholder="要確認"' + (type === 'number' ? ' inputmode="decimal" step="any"' : ''))
      ).join('')}</div></section>`).join('')}`;
}

function dateFields(job, key, label, time = key + 'Time', required = false) {
  return `<div class="dateGroup">
    <div class="dateFields">
      ${field(job, key, label, 'date', required ? 'required' : '')}
      ${time ? field(job, time, '時刻（任意）', 'time') : ''}
    </div>
    <div class="dateButtons">
      <button type="button" data-day="0">今日</button>
      <button type="button" data-day="1">明日</button>
      ${time ? '<button type="button" data-clear="time">時刻を消す</button>' : ''}
      ${required ? '' : '<button type="button" data-clear="date">日程を消す</button>'}
    </div>
  </div>`;
}

function progressForm(job) {
  return `<section><label>進捗<select name="stage">${options(stages, job.stage)}</select></label>
    ${field(job, 'action', '次の対応内容')}
    ${dateFields(job, 'follow', '対応期限', null)}
    <small>対応後は期限を消すか、次の期限に変更してください。</small></section>
    <section><h2>個別の確認</h2><p>進捗とは別に記録します。</p>
    ${checks.map((label, i) => `<label class="row">${label}
      <select name="check${i}">${options(statuses, job.checks?.[label])}</select></label>`).join('')}</section>`;
}

export function jobForm(job, customers, customerId) {
  const selected = job.customerId || customerId;
  const customerOptions = customers.map(c =>
    `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.name || '氏名未登録')} ／ ${esc(c.address || c.phone)}</option>`
  ).join('');
  return `<form autocomplete="off" class="caseEditor">
    ${heading(job.id ? '案件を編集' : '新規案件')}
    <div class="tabs">${Object.entries(tabs).map(([key, label]) =>
      `<button type="button" data-tab="${key}">${label}</button>`).join('')}</div>
    <div class="panes">
    <div data-panel="basic"><section><h2>顧客情報</h2>
      <label>顧客を選択<select name="customerId"><option value="">新しい顧客を登録</option>${customerOptions}</select></label>
      <fieldset id="newPerson">${customerFields({})}</fieldset>
      <p id="existing"></p>
    </section><section><h2>案件情報</h2>
      ${field(job, 'title', '案件名（任意）', 'text', 'placeholder="例：エコキュート交換"')}
      ${field(job, 'site', '現場住所', 'text', 'placeholder="空欄の場合は顧客住所を使用"')}
      <small>写真は案件の保存後に登録できます。</small></section></div>
    <div data-panel="survey">${surveyForm(job)}</div>
    <div data-panel="progress">${progressForm(job)}</div>
    <div data-panel="dates"><section><h2>日程</h2>
      ${Object.entries(schedule).filter(([key]) => key !== 'follow').map(([key, label]) =>
        dateFields(job, key, label + '日')
      ).join('')}</section></div>
    </div>
    ${saveBar(job.id ? 'job/' + job.id : selected ? 'customer/' + selected : 'home')}
    </form>`;
}

export function readJob(form) {
  const fields = Object.fromEntries(new FormData(form));
  let customer;
  if (!fields.customerId) {
    fields.customerId = crypto.randomUUID();
    customer = { id: fields.customerId };
    for (const key of ['name', 'phone', 'address', 'memo']) {
      customer[key] = fields[key];
      delete fields[key];
    }
  }
  fields.checks = {};
  checks.forEach((key, i) => {
    fields.checks[key] = fields['check' + i];
    delete fields['check' + i];
  });
  return { fields, customer };
}

export function jobView(job, customer, count) {
  const edit = '#edit/' + job.id + '/';
  const dates = Object.entries(schedule).map(([key, label]) =>
    [label, [job[key], job[key + 'Time']].filter(Boolean).join(' ')]);
  return `${back('jobs', '案件一覧')}
    <section><div class="row"><span class="tag">${esc(job.stage)}</span><a href="${edit}basic">案件を編集</a></div>
      <h1>${esc(jobName(job, customer))}</h1><p>${esc(job.site || customer.address || '住所未登録')}</p>
      <a href="#customer/${customer.id}">${icon('customers')}顧客情報・編集${icon('next')}</a>
      <div class="grid actions"><a class="btn" href="${edit}survey">${icon('sheet')}現調入力</a>
        <a class="btn" href="#photos/${job.id}">${icon('camera')}写真 (${count})</a>
        <a class="btn light" href="${edit}progress">進捗を更新</a><a class="btn light" href="${edit}dates">予定を編集</a></div>
      ${values([['次の対応', job.action], ['対応期限', job.follow]])}
    </section>
    <section><h2>日程</h2>${values(dates.slice(0, -1))}</section>
    <section><h2>個別の確認</h2>${values(checks.map(label => [label, job.checks[label]]))}
      <details><summary>進捗履歴</summary>
      ${job.history.slice().reverse().map(h =>
        `<p>${new Date(h.at).toLocaleString('ja-JP')}　${esc(h.stage)}</p>`
      ).join('') || '履歴なし'}</details></section>
    <section><div class="row"><h2>現地調査</h2><a href="#sheet/${job.id}">用紙・印刷${icon('next')}</a></div>
      ${surveyGroups.map(([group, fields]) => `<details><summary>${group}</summary>
        ${values(fields.map(([key, label]) => [label, job[key]]))}</details>`).join('')}
      <p>施工可否は必ず人が最終確認してください。</p></section>
    <button class="danger" data-action="removeJob">案件を削除</button>`;
}

export function sheet(job, c) {
  return `<div class="row noPrint">${back('job/' + job.id, '案件詳細')}
    <button data-action="print">印刷・PDF保存</button></div>
    <section class="paper"><h1>エコキュート交換　現地調査用紙</h1>
    ${values([['氏名', c.name], ['電話番号', c.phone], ['現場住所', job.site || c.address], ['現調日', job.survey]])}
    ${surveyGroups.map(([group, fields]) => `<h2>${group}</h2>
      ${values(fields.map(([key, label]) => [label, job[key]]))}`).join('')}
    <p>施工可否は必ず人が最終確認してください。　確認者：　　　　　　</p></section>`;
}

export function photoView(job, customer, photos) {
  return `${back('job/' + job.id, '案件詳細')}${heading('現場写真')}<p>${esc(jobName(job, customer))}</p>
    <section><form autocomplete="off">
    <label>写真の分類<select name="category">${options(categories)}</select></label>
    ${field({}, 'note', '写真メモ（任意）')}
    <div class="grid actions">
      <label class="btn">${icon('camera')}撮影<input type="file" accept="image/*" capture="environment"></label>
      <label class="btn light">写真を選択<input type="file" accept="image/*"></label>
    </div>
    <small>撮影・選択すると圧縮して保存します。写真がなくても現調入力は可能です。</small></form></section>
    <section><h2>保存した写真（${photos.length}）</h2>
    ${categories.map(category => {
      const group = photos.filter(p => p.category === category);
      return group.length ? `<h3>${category}</h3><div class="gallery">${group.map(p =>
        `<a href="#photo/${p.id}"><img loading="lazy" data-image="${p.id}" alt="${category}"><small>${esc(p.note)}</small></a>`
      ).join('')}</div>` : '';
    }).join('')}</section>`;
}

export function photoForm(p) {
  return `${back('photos/' + p.jobId, '現場写真')}
    <img class="preview" data-image="${p.id}" alt="${p.category}">
    <form autocomplete="off"><section>
    <small>登録日時　${new Date(p.at).toLocaleString('ja-JP')}</small>
    <label>写真の分類<select name="category">${options(categories, p.category)}</select></label>
    ${field(p, 'note', '写真メモ')}
    <button type="button" class="danger" data-action="removePhoto">写真を削除</button>
    </section>${saveBar('photos/' + p.jobId)}</form>`;
}

export function scheduleForm(day, jobs, customers) {
  return `${heading('予定を登録')}
    <form autocomplete="off"><section>
      <label>案件<select name="jobId" required>
        <option value="">案件を選択</option>
        ${jobs.map(j => `<option value="${j.id}">${esc(jobName(j, customers.get(j.customerId)))} ／ ${esc(j.site || customers.get(j.customerId).address)}</option>`).join('')}
      </select></label>
      <label>予定の種類<select name="kind">
        ${Object.entries(schedule).filter(([key]) => key !== 'follow').map(([key, label]) =>
          `<option value="${key}">${label}</option>`).join('')}
      </select></label>
      ${dateFields({ day }, 'day', '日付', 'time', true)}
      <p>各案件に種類ごとに1件登録できます。日程を変更しても進捗は変わりません。</p>
    </section>${saveBar('calendar/' + day)}</form>`;
}
