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
