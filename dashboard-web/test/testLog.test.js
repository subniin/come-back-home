import test from 'node:test';
import assert from 'node:assert/strict';
import { createBleLink } from '../src/ble.js';
import { readRecording } from '../src/replay.js';
import { claimNumber, cleanInfo, createWriteQueue, eventEntry, fileName, lineEntry, livePoints, toFileText } from '../src/testLog.js';

const at = new Date(2026, 11, 23, 15, 30, 5).getTime();
const mkRun = (over = {}) => ({
  id: 'r1', source: 'live', startedAt: at, durationMs: 9000, no: 3, rev: 1,
  info: cleanInfo({ kind: '직선', distanceM: '10' }), start: { connected: true, phase: 'IDLE' }, ...over,
});
const parse = (text) => text.trim().split('\n').map((l) => JSON.parse(l));

test('파일 이름: 현지 날짜·시각, 경로 종류, 차수. 다시 저장과 시뮬레이션은 이름이 다르다', () => {
  assert.equal(fileName(mkRun()), '20261223-1530_직선_03.jsonl');
  assert.equal(fileName(mkRun({ rev: 2 })), '20261223-1530_직선_03_v2.jsonl');
  assert.equal(fileName(mkRun({ source: 'sim', no: 12 })), '20261223-1530_직선_12_SIM.jsonl');
  assert.equal(fileName(mkRun({ info: cleanInfo() })), '20261223-1530_기타_03.jsonl');
});

test('빈칸과 잘못된 값은 0이 아니라 null, 음수는 어긋남에만 허용', () => {
  const i = cleanInfo({ distanceM: '', actualSteps: '-3', alongM: '-0.4', acrossM: '0', result: '아무거나', walker: ' A ' });
  assert.equal(i.distanceM, null);
  assert.equal(i.actualSteps, null);
  assert.equal(i.alongM, -0.4);
  assert.equal(i.acrossM, 0);
  assert.equal(i.result, null);
  assert.equal(i.walker, 'A');
  assert.equal(i.kind, '기타');
});

test('파일 하나에 줄·시각·명령·끊김·지점·보정값이 들어가고, 기존 재생기가 받은 줄만 그대로 읽는다', () => {
  const entries = [
    eventEntry('live', 0.04, at, 'cmd', { cmd: 'CAL' }),
    lineEntry('live', 20.123, at + 20, 'CAL,steplen=0.710,headoff=-3.5'),
    lineEntry('live', 500, at + 500, 'STEP,1000,0.00,0.71,1.0'),
    eventEntry('live', 600, at + 600, 'point', { n: 1 }),
    eventEntry('live', 700, at + 700, 'point', { n: 2 }),
    eventEntry('live', 710, at + 710, 'point_undo', { n: 2 }),
    eventEntry('live', 800, at + 800, 'link', { state: '끊김' }),
    eventEntry('live', 1300, at + 1300, 'link', { state: '연결됨' }),
    lineEntry('live', 1400, at + 1400, '이상한 "줄", {그대로}'),
  ];
  const text = toFileText(mkRun(), entries);
  const [head, ...rest] = parse(text);
  assert.deepEqual(rest, entries);
  assert.deepEqual(head.calibration, { steplen: 0.71, headoff: -3.5, at: 20.1 });
  assert.deepEqual(head.counts, { lines: 3, steps: 1, commands: 1, drops: 1 });
  assert.deepEqual(head.points, [{ n: 1, at: 600, wall: at + 600 }]);
  assert.equal(head.info.distanceM, 10);
  assert.equal(head.firmware.version, null);

  const back = readRecording(text);
  assert.equal(back.ok, true, back.error);
  assert.equal(back.source, 'live');
  assert.deepEqual(back.records.map((r) => r.line), entries.filter((e) => e.line).map((e) => e.line));
  assert.equal(back.records[0].t, 20.1);
});

test('CAL 응답이 없으면 보정값은 null이다', () => {
  assert.equal(parse(toFileText(mkRun(), [lineEntry('live', 1, at, 'HAP,1,00')]))[0].calibration, null);
});

test('지점 취소는 마지막 지점만 되돌린다', () => {
  const e = (ev, n) => eventEntry('live', n, at, ev, { n });
  assert.deepEqual(livePoints([e('point', 1), e('point', 2), e('point_undo', 2), e('point', 2), e('point', 3)]).map((p) => p.n), [1, 2, 3]);
  assert.deepEqual(livePoints([e('point_undo', 1)]), []);
});

test('긴 기록(6만 줄)에서 앞뒤가 잘리지 않는다', () => {
  const entries = [];
  for (let i = 0; i < 60000; i++) entries.push(lineEntry('live', i * 60, at + i * 60, i % 6 ? `HEAD,${i}` : `STEP,${i},0.00,1.00,0.0`));
  const back = readRecording(toFileText(mkRun(), entries));
  assert.equal(back.records.length, 60000);
  assert.equal(back.records[0].line, 'STEP,0,0.00,1.00,0.0');
  assert.equal(back.records[59999].line, 'HEAD,59999');
});

test('연결 직후 자동으로 보내는 명령까지 onSend로 알린다', async () => {
  const ch = { async writeValueWithoutResponse() {}, async startNotifications() {}, addEventListener() {}, removeEventListener() {} };
  const gatt = { connected: false, async connect() { gatt.connected = true; return { getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }; }, disconnect() {} };
  const sent = [];
  const link = createBleLink({ onLine() {}, onSend: (c) => sent.push(c), bluetooth: { requestDevice: async () => ({ id: 'x', gatt, addEventListener() {} }) } });
  assert.equal(await link.send('CAL'), false);
  await link.connect();
  await link.send('CAL');
  assert.deepEqual(sent, ['TRACK ON', 'STATUS', 'CAL']);
});

test('보관 대기열: 실패한 묶음을 순서대로, 겹치지 않게 다시 쓴다', async () => {
  const disk = [];
  let fail = 4;
  let trouble = 0;
  const q = createWriteQueue(async (batch) => {
    await null;
    if (fail-- > 0) throw new Error('시험');
    disk.push(...batch);
  }, () => trouble++, [1]);
  const p = q.push(1);
  q.push(2);
  await new Promise((r) => setTimeout(r, 2));
  q.push(3);
  await p;
  assert.deepEqual(disk, [1, 2, 3]);
  assert.equal(trouble, 1);
  await q.push(4);
  assert.deepEqual(disk, [1, 2, 3, 4]);
});

test('차수는 같은 날 같은 출처의 다른 기록보다 크다', () => {
  const run = mkRun({ id: 'new', no: 1 });
  const day = 86400000;
  assert.equal(claimNumber(run, []), 1);
  assert.equal(claimNumber(run, [run, mkRun({ id: 'a', no: 4 }), mkRun({ id: 'b', no: 9, source: 'sim' }), mkRun({ id: 'c', no: 12, startedAt: at - day })]), 5);
});

test('빠진 줄은 머리말에 남긴다', () => {
  assert.deepEqual(parse(toFileText(mkRun(), []))[0].missing, { possible: false, lines: 0 });
  assert.deepEqual(parse(toFileText(mkRun({ missing: { possible: true, lines: null } }), []))[0].missing, { possible: true, lines: null });
});
