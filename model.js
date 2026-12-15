export const stages = [
  '問い合わせ', '現調予定', '現調完了', '見積原案', '上司承認待ち', '見積提出',
  '契約', '発注', '工事確定', '着工', '完工', '補助金申請', '入金待ち', '完了', '失注'
];
export const checks = ['上司承認', '見積提出', '契約', '発注', '完工', '補助金', '入金'];
export const statuses = ['要確認', '済', '対象外'];
export const categories = [
  '現場全景', '銘板', '貯湯タンク', 'ヒートポンプ', '搬入経路', '基礎', '配管', '電源', '現調用紙', '施工後', 'その他'
];
export const schedule = {
  survey: '現調', available: '工事候補', work: '工事確定', delivery: '納品', due: '振込期限', follow: '次の対応'
};
export const surveyGroups = [
  ['既設エコキュート', [
    ['maker', 'メーカー'], ['model', 'セット品番'], ['tank', 'タンク品番'], ['hp', 'ヒートポンプ品番'],
    ['capacity', '容量（L）', 'number'], ['type', '給湯方式・形状']
  ]],
  ['設置スペース・搬入経路', [
    ['width', '設置幅（mm）', 'number'], ['depth', '奥行（mm）', 'number'],
    ['height', '高さ（mm）', 'number'], ['path', '搬入最小幅（mm）', 'number'],
    ['route', '段差・曲がり角・障害物', 'textarea']
  ]],
  ['施工条件・ご要望', [
    ['base', '基礎'], ['pipes', '配管'], ['power', '電源'], ['extra', '追加工事の確認事項'],
    ['wish', '希望・予算', 'textarea'], ['notes', '基礎・配管・電源・特記事項', 'textarea']
  ]]
];

export function dateKey(date = new Date()) {
  return [String(date.getFullYear()).padStart(4, '0'), ...[date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, '0'))].join('-');
}

export function validDay(day) {
  return typeof day === 'string' && !day.startsWith('0000') && /^\d{4}-\d{2}-\d{2}$/.test(day) && dateKey(new Date(day + 'T12:00:00')) === day;
}

export function events(data) {
  return data.jobs.flatMap(job => Object.keys(schedule).filter(key => job[key]).map(key => ({
    job, key, date: job[key], time: job[key + 'Time'] || ''
  }))).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}

export function overdue(event, today) {
  const { key, job, date } = event;
  if (date >= today || ['完了', '失注'].includes(job.stage)) return false;
  return key === 'follow' || (key === 'due' && !['済', '対象外'].includes(job.checks.入金));
}

export function updateJob(job, fields, now = new Date().toISOString()) {
  const history = [...(job.history || [])];
  if (fields.stage && fields.stage !== job.stage) history.push({ stage: fields.stage, at: now });
  return { ...job, ...fields, id: job.id || crypto.randomUUID(), history, updated: now };
}

function requireValid(value) {
  if (!value) throw new Error('データ形式が正しくありません。');
}

function ids(records) {
  requireValid(Array.isArray(records));
  const result = new Set();
  for (const item of records) {
    requireValid(item && typeof item.id === 'string' && /^[a-zA-Z0-9-]+$/.test(item.id) && !result.has(item.id));
    result.add(item.id);
  }
  return result;
}

function strings(record, keys) {
  for (const key of keys) requireValid(!(key in record) || typeof record[key] === 'string');
}

function validTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

const surveyFields = surveyGroups.flatMap(([, fields]) => fields);
const measurements = surveyFields.filter(([, , type]) => type === 'number').map(([key]) => key);

// 数値入力欄でブラウザが空文字に変換してしまう値は、復元前に検出する。
function numericInput(value) {
  return /^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(value) && Number.isFinite(Number(value));
}

export function validate(data) {
  requireValid(data?.version === 2);
  const customers = ids(data.customers);
  const jobs = ids(data.jobs);
  ids(data.photos);
  for (const customer of data.customers) {
    requireValid(typeof customer.name === 'string');
    strings(customer, ['address', 'phone', 'memo']);
  }
  for (const job of data.jobs) {
    requireValid(customers.has(job.customerId) && stages.includes(job.stage));
    strings(job, ['title', 'site', 'action', ...surveyFields.map(([key]) => key)]);
    for (const key of measurements) {
      if (job[key]) requireValid(numericInput(job[key]));
    }
    for (const key of Object.keys(schedule)) {
      const day = job[key];
      const time = job[key + 'Time'];
      strings(job, [key, key + 'Time']);
      if (day) requireValid(validDay(day));
      if (time) requireValid(day && /^([01]\d|2[0-3]):[0-5]\d$/.test(time));
    }
    requireValid(job.checks && typeof job.checks === 'object' && !Array.isArray(job.checks));
    for (const [label, status] of Object.entries(job.checks)) {
      requireValid(checks.includes(label) && statuses.includes(status));
    }
    requireValid(Array.isArray(job.history) && job.history.every(h => stages.includes(h.stage) && validTimestamp(h.at)));
    if (job.updated !== undefined) requireValid(validTimestamp(job.updated));
  }
  for (const photo of data.photos) {
    requireValid(jobs.has(photo.jobId) && categories.includes(photo.category) && validTimestamp(photo.at));
    strings(photo, ['note']);
  }
  return data;
}

// 0.1 は案件ごとに顧客情報を持つ。同名・同住所でも別の顧客として扱う。
export function migrate(rows) {
  ids(rows);
  const data = { version: 2, customers: [], jobs: [], photos: [] };
  for (const { name = '', address = '', phone = '', ...job } of rows) {
    const customerId = crypto.randomUUID();
    data.customers.push({ id: customerId, name, address, phone });
    data.jobs.push({ stage: stages[0], ...job, customerId, checks: {}, history: [] });
  }
  return validate(data);
}
