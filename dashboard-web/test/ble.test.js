import test from 'node:test';
import assert from 'node:assert/strict';
import { createWriteQueue, encodeCommand, MAX_CMD_BYTES } from '../src/ble.js';

test('write queue continues after one failure', async () => {
  const seen = [];
  const errors = [];
  const enqueue = createWriteQueue(async (payload) => {
    seen.push(payload);
    if (payload === 'bad') throw new Error('write failed');
    return payload;
  }, (err) => errors.push(err.message));

  const first = enqueue('ok1');
  const second = enqueue('bad');
  const third = enqueue('ok2');

  assert.equal(await first, 'ok1');
  await assert.rejects(second, /write failed/);
  assert.equal(await third, 'ok2');
  assert.deepEqual(seen, ['ok1', 'bad', 'ok2']);
  assert.deepEqual(errors, ['write failed']);
});

test('commands longer than 20 bytes are rejected', () => {
  const short = encodeCommand('START');
  assert.equal(short.length <= MAX_CMD_BYTES, true);
  assert.throws(() => encodeCommand('SIM STEP 1234567890 12'), /20바이트/);
});
