import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeJsonl, parseJsonl } from '../src/replay.js';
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
  assert.equal(decideSourceBadge('replay').label.includes('REPLAY'), true);
});
