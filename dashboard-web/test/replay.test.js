import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecorder, encodeJsonl, parseJsonl, readRecording } from '../src/replay.js';
import { decideSourceBadge } from '../src/store.js';

test('JSONL roundtrip keeps original lines and times', () => {
  const recs = [
    { t: 0, line: 'HAP,1000,00' },
    { t: 12.5, line: 'PHASE,RECORDING' },
  ];
  const parsed = parseJsonl(encodeJsonl(recs));
  assert.deepEqual(parsed, recs);
});

test('replay badge helper', () => {
  assert.equal(decideSourceBadge('replay', { replaySource: 'live' }).label.includes('REPLAY'), true);
});

test('bad recording reports an error and missing source is unknown', () => {
  const bad = readRecording('{not json');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /읽을 수 없습니다/);

  const missing = readRecording('{"t":0,"line":"HAP,1,00"}\n');
  assert.equal(missing.ok, true);
  assert.equal(missing.source, 'unknown');
  assert.equal(decideSourceBadge('replay', { replaySource: missing.source }).label, '출처 불명');
});

test('SIM recording stores source and replay badge says SIM 녹화', () => {
  const rec = createRecorder();
  rec.setSource('sim');
  rec.add('HAP,1,01', 10);
  rec.add('PHASE,RECORDING', 20);
  const loaded = readRecording(rec.toJsonl());
  assert.equal(loaded.ok, true);
  assert.equal(loaded.source, 'sim');
  assert.equal(loaded.records.length, 2);
  assert.equal(decideSourceBadge('replay', { replaySource: loaded.source }).label, 'SIM 녹화');

  rec.setSource('live');
  rec.add('HAP,2,00', 30);
  const mixed = readRecording(rec.toJsonl());
  assert.equal(mixed.source, 'live');
  assert.equal(mixed.records.length, 1);
  assert.equal(mixed.records[0].line, 'HAP,2,00');
});

import { saveText } from '../src/replay.js';
import { createSimulator } from './fakeSim.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runSim() {
  const lines = [];
  const sim = createSimulator((l) => lines.push(l));
  sim.start();
  return { sim, lines, masks: () => lines.filter((l) => l.startsWith('HAP,')).map((l) => l.split(',')[2]) };
}

test('SIM block: 44 pattern finishes, then NO_ROUTE all-on is never overwritten by a late 44', async () => {
  const { sim, lines, masks } = runSim();
  sim.command('START');
  sim.command('SIM STEP 0 3');
  sim.command('RETURN');
  sim.command('BLOCK');
  await sleep(1700);
  sim.stop();
  const m = masks();
  const firstFF = m.indexOf('FF');
  assert.ok(firstFF > 0, 'FF reached');
  assert.equal(m.slice(firstFF).includes('44'), false);
  assert.ok(lines.some((l) => l.startsWith('PHASE,NO_ROUTE')));
});

test('SIM cancel is ignored while recording (firmware only cancels return, no-route, arrived)', () => {
  const { sim, lines } = runSim();
  sim.command('START');
  sim.command('CANCEL');
  sim.stop();
  assert.equal(lines.some((l) => l.includes('복귀 취소')), false);
});

test('saving after a replay does not give an empty file', () => {
  const rec = createRecorder();
  const records = [{ t: 0, line: 'HAP,1,01' }];
  const text = saveText(rec, records, 'sim');
  assert.match(text, /"source":"sim"/);
  assert.match(text, /HAP,1,01/);
  assert.equal(saveText(rec, [], 'unknown'), null);
});
