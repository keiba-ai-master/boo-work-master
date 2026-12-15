import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateKey, events, migrate, overdue, stages, updateJob, validate } from '../model.js';

test('0.1 の案件ID、入力値、全進捗を保持し同姓同名を自動統合しない', () => {
  const input = stages.map((stage, n) => ({
    id: 'test-' + n, name: '架空テスト', address: '架空住所', phone: '', stage,
    maker: 'テスト', model: 'A', hp: 'B', tank: 'C', capacity: '0', type: 'テスト',
    width: '30', depth: '40', height: '50', path: '20', wish: '', notes: 'メモ\n確認',
    survey: '2028-02-29', available: '', delivery: '', work: '', due: ''
  }));
  const data = migrate(input);
  assert.equal(new Set(data.jobs.map(j => j.customerId)).size, input.length);
  for (const [i, job] of data.jobs.entries()) {
    const { id, ...c } = data.customers.find(c => c.id === job.customerId);
    const { customerId, history, checks, ...fields } = job;
    assert.deepEqual({ ...c, ...fields }, input[i]);
  }
  assert.equal(migrate([{ id: 'blank', name: '' }]).customers[0].name, '');
});

test('移行時に不正ID、重複、存在しない日付を拒否', () => {
  for (const rows of [[{ id: 'a"' }], [{ id: 'A' }, { id: 'A' }], [{ id: 'a', survey: '2025-02-29' }]]) {
    assert.throws(() => migrate(rows));
  }
});

test('復元時に不正な顧客参照・写真参照・進捗・時刻を拒否', () => {
  const data = migrate([{ id: 'a' }]);
  for (const patch of [{ customerId: 'b' }, { checks: { 入金: '不正' } }, { workTime: '12:30' },
    { work: '2025-01-01', workTime: '24:05' }]) {
    assert.throws(() => validate({ ...data, jobs: [{ ...data.jobs[0], ...patch }] }));
  }
  assert.throws(() => validate({ ...data, photos: [
    { id: 'test', jobId: 'b', category: '銘板', at: new Date().toISOString() }
  ] }));
});

test('進捗が変わったときだけ履歴を追加', () => {
  const a = updateJob({}, { stage: '問い合わせ' });
  const b = updateJob(a, { stage: a.stage, title: 'テスト' });
  const c = updateJob(b, { stage: '見積提出' });
  assert.equal(b.history.length, 1);
  assert.deepEqual(c.history.map(row => row.stage), ['問い合わせ', '見積提出']);
  assert.equal(a.id, c.id);
});

test('端末暦日の境界と予定の並べ替え', () => {
  assert.equal(dateKey(new Date(2028, 1, 29, 0, 1)), '2028-02-29');
  const data = migrate([{ id: 'a', work: '2028-03-01', survey: '2028-02-29', workTime: '11:00',
    delivery: '2028-03-01', deliveryTime: '09:00', due: '2028-03-31', available: '2028-02-28' }]);
  assert.deepEqual(events(data).map(e => e.key), ['available', 'survey', 'delivery', 'work', 'due']);
});

test('入金済・対象外・完了・失注の期限警告を抑制', () => {
  const job = { checks: {}, stage: '入金待ち' };
  const e = { job, date: '2026-01-01', key: 'due' };
  const today = '2026-01-02';
  assert.ok(overdue(e, today));
  assert.ok(!overdue(e, e.date));
  for (const status of ['済', '対象外']) {
    job.checks.入金 = status;
    assert.ok(!overdue(e, today));
  }
  e.key = 'follow';
  assert.ok(overdue(e, today));
  for (const stage of ['完了', '失注']) {
    job.stage = stage;
    assert.ok(!overdue(e, today));
  }
});

test('日程のみの変更で進捗が変わらない', () => {
  const job = updateJob({}, { stage: '現調予定' });
  const updated = updateJob(job, { work: '2028-02-29' });
  assert.equal(updated.stage, job.stage);
  assert.deepEqual(updated.history, job.history);
});

test('現調数値は空欄・小数・0を保持し、ブラウザが消す形式を拒否する', () => {
  for (const width of ['', '0', '1.5', '1e2']) {
    assert.equal(migrate([{ id: 'test', width }]).jobs[0].width, width);
  }
  for (const width of ['100mm', '1.', '0x50', 'Infinity', '1e310']) {
    assert.throws(() => migrate([{ id: 'test', width }]));
  }
});
