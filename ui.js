import { dateKey, schedule, events, overdue, stages } from './model.js';

const paths = {
  home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
  jobs: 'M3 6h18v14H3z M8 6V3h8v3 M3 11q9 4 18 0 M12 12v3',
  customers: 'M15 21v-2a6 6 0 0 0-12 0v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M17 4a4 4 0 0 1 0 7 M18 14q4 1 4 7',
  calendar: 'M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4 M8 14h1 M14 14h1 M8 17h1',
  settings: 'M4 7h4m5 0h7M4 17h8m5 0h3 M13 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0 M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  plus: 'M12 5v14M5 12h14',
  next: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3Z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  sheet: 'M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h3',
  check: 'M4 12l5 5L20 6',
  money: 'M6 4l6 9 6-9 M12 13v8 M6 12h12 M6 16h12',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2'
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

export const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function options(values, selected) {
  return values.map(value => `<option${value === selected ? ' selected' : ''}>${esc(value)}</option>`).join('');
}

export function field(record, key, label, type = 'text', attrs = '') {
  const value = esc(record[key]);
  const input = type === 'textarea'
    // HTML パーサーが textarea 直後の改行を1つ捨てるため、先に1つ補う。
    ? `<textarea name="${key}" ${attrs}>\n${value}</textarea>`
    : `<input type="${type}" name="${key}" value="${value}" ${attrs}>`;
  return `<label>${label}${input}</label>`;
}

export function heading(title, link = '', label = '') {
  return `<div class="row heading"><h1>${esc(title)}</h1>
    ${link ? `<a class="btn" href="#${link}">${icon('plus')}${label}</a>` : ''}</div>`;
}

export function back(link, label) {
  return `<a class="back" href="#${link}">${icon('back')}${label}</a>`;
}

export function dayLabel(day) {
  const date = new Date(day + 'T12:00:00');
  return date.toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });
}

export function nav(page) {
  const links = { home: 'ホーム', jobs: '案件', customers: '顧客', calendar: '予定', settings: '設定' };
  const active = ({ customer: 'customers', schedule: 'calendar' })[page] || (page in links ? page : 'jobs');
  return Object.entries(links).map(([key, label]) =>
    `<a href="#${key}" ${key === active ? 'aria-current="page"' : ''}>${icon(key)}${label}</a>`).join('');
}

export function jobName(job, customer) {
  return [customer.name || '氏名未登録', job.title].filter(Boolean).join(' · ');
}

export function jobRow(job, customer) {
  return `<a class="entry" href="#job/${job.id}"><div class="grow">
    <strong>${esc(jobName(job, customer))}</strong>
    <small>${esc(job.site || customer.address || '住所未登録')}</small></div>
    <span class="tag">${esc(job.stage)}</span>${icon('next')}</a>`;
}

export function listing(data, customers, query, stage, people) {
  const match = values => values.join(' ').normalize('NFKC').toLowerCase()
    .includes(query.trim().normalize('NFKC').toLowerCase());
  if (people) {
    return data.customers.filter(c => match([c.name, c.address, c.phone])).map(c =>
      `<a href="#customer/${c.id}" class="entry"><div class="grow"><strong>${esc(c.name || '氏名未登録')}</strong>
      <small>${esc(c.address || c.phone || '連絡先未登録')}</small></div>
      ${data.jobs.filter(j => j.customerId === c.id).length}件${icon('next')}</a>`
    ).join('') || '<p class="empty">該当する顧客はいません</p>';
  }
  return data.jobs.filter(j => {
    const c = customers.get(j.customerId);
    return (!stage || j.stage === stage) && match([c.name, c.address, c.phone, j.site, j.title, j.maker, j.model, j.tank, j.hp]);
  }).map(j => jobRow(j, customers.get(j.customerId))).join('') ||
    '<p class="empty">該当する案件はありません</p>';
}

export function listView(people, stage, home = false) {
  const title = people ? '顧客台帳' : '案件一覧';
  return `${home ? '' : heading(title, people ? 'person' : 'new', people ? '顧客登録' : '新規案件')}
    <section>${home ? '<h2>案件一覧</h2>' : ''}
      <label class="search">${icon('search')}<input type="search" id="q" aria-label="検索"
        placeholder="${people ? '氏名・住所・電話番号' : '氏名・住所・品番で検索'}"></label>
      ${people || home ? '' : `<select id="stage" aria-label="進捗で絞り込み"><option value="">すべての進捗</option>${options(stages, stage)}</select>`}
      <div id="list"></div>
    </section>`;
}

function agenda(rows, customers, withDate = true) {
  return rows.map(({ job, key, date, time }) =>
    `<a class="entry event ${key}" href="#job/${job.id}"><div class="grow">
    <small>${withDate ? date + ' ' : ''}${time || '時間未定'}　<b>${schedule[key]}</b></small>
    <strong>${esc(jobName(job, customers.get(job.customerId)))}</strong>
    ${key === 'follow' ? `<small>${esc(job.action)}</small>` : ''}</div>${icon('next')}</a>`
  ).join('') || '<p class="empty">予定はありません</p>';
}

export function home(data, customers) {
  const today = dateKey();
  const rows = events(data);
  const late = rows.filter(e => overdue(e, today));
  const upcoming = rows.filter(e => e.date === today);
  const counters = [['現調予定', 'sheet'], ['上司承認待ち', 'clock'], ['工事確定', 'jobs'], ['入金待ち', 'money']];
  return `<div class="row heading"><div><small>${dayLabel(today)}</small><h1>案件ダッシュボード</h1></div>
    <a class="btn" href="#new">${icon('plus')}新規案件</a></div>
    <div class="stats">${counters.map(([stage, symbol]) =>
      `<a href="#jobs/${stages.indexOf(stage)}"><span>${icon(symbol)}${stage}</span>
      <b>${data.jobs.filter(j => j.stage === stage).length}</b> 件</a>`).join('')}</div>
    ${late.length ? `<section class="late"><h2>期限超過 · ${late.length}件</h2>${agenda(late, customers)}</section>` : ''}
    <section><div class="row"><h2>${icon('calendar')} 今日の予定</h2><a href="#calendar">カレンダー${icon('next')}</a></div>
      ${agenda(upcoming, customers, false)}</section>
    ${data.jobs.length ? listView(false, '', true) : `<section class="start">
      <svg viewBox="0 0 144 94" aria-hidden="true">
        <circle cx="76" cy="46" r="44" fill="#e4f4f3" stroke="none"/>
        <path d="M6 85h131M18 81V13h37v68H18m0-57h37m-10-6h4M25 82v3m23-3v3M69 81V48h56v33H69m7 1v3m42-3v3" fill="#fff"/>
        <path d="M109 49v31m5-23h6m-6 4h6M56 63h6v10h6m-12-4h3v9h9"/>
        <circle cx="89" cy="64" r="12" fill="#e4f4f3"/><path d="M89 64q-6-8 1-9t-1 9q10-1 7 5t-7-5q-5 9-8 3t8-3" fill="#14867e"/>
        <path d="M104 14v16m-8-8h16M76 29v8m-4-4h8" stroke="#14867e"/>
      </svg>
      <h2>最初の案件を登録しましょう</h2>
      <p>顧客の登録も一緒にできます。<br>現調や写真はあとから追加できます。</p>
      <a class="btn" href="#new">${icon('plus')}案件を登録</a></section>`}
  `;
}

export function calendar(data, customers, selected) {
  const rows = events(data);
  if (selected === 'all') return `${heading('予定一覧')}${back('calendar', '月表示')}<section>${agenda(rows, customers)}</section>`;
  const date = new Date(selected + 'T12:00:00');
  const year = date.getFullYear();
  const month = date.getMonth();
  const first = new Date(year, month, 1);
  const days = new Date(year, month + 1, 0).getDate();
  const link = offset => '#calendar/' + dateKey(new Date(year, month + offset, 1));
  const today = dateKey();
  return `${heading('カレンダー', 'new', '新規案件')}
    <section><div class="row">
      <a class="square" href="${link(-1)}" aria-label="前月">${icon('back')}</a>
      <h2>${year}年${month + 1}月</h2>
      <a class="square" href="${link(1)}" aria-label="翌月">${icon('next')}</a></div>
      <div class="month">${Array.from('日月火水木金土', d => `<span>${d}</span>`).join('')}
      ${'<i></i>'.repeat(first.getDay())}
      ${Array.from({ length: days }, (_, n) => {
        const day = dateKey(new Date(year, month, n + 1));
        const count = rows.filter(r => r.date === day).length;
        return `<a href="#calendar/${day}" aria-label="${day} 予定${count}件"
          class="${day === today ? 'today' : ''}" ${day === selected ? 'aria-current="date"' : ''}>
          ${n + 1}${count ? `<small>${count}件</small>` : ''}</a>`;
      }).join('')}</div>
      <div class="row"><a href="#calendar">今日</a><a href="#calendar/all">すべての予定${icon('next')}</a></div>
    </section>
    <section><div class="row"><h2>${dayLabel(selected)}の予定</h2>
      ${data.jobs.length ? `<a href="#schedule/${selected}">${icon('plus')}予定を登録</a>` : ''}</div>
      ${agenda(rows.filter(r => r.date === selected), customers, false)}</section>`;
}
