import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LineAssembler,
  imuLine,
  parseGuide,
  parseHap,
  parsePhase,
  parseStep,
} from '../src/lineProtocol.js';

function b(s) {
  return new TextEncoder().encode(s);
}

test('STEP/GUIDE/PHASE parse like LineProtocol.java', () => {
  const s = parseStep('STEP,1234,1.50,-2.00,90.0');
  assert.equal(s.t, 1234);
  assert.equal(s.x, 1.5);
  assert.equal(s.y, -2);
  assert.equal(s.heading, 90);

  let g = parseGuide('GUIDE,dir=3,wp=5,remain=12.3m');
  assert.deepEqual(g, { dir: 3, wp: 5, remain: 12.3 });
  g = parseGuide('GUIDE,dir=3,wp=-1,remain=12.3m,GPS');
  assert.equal(g.wp, -1);

  let p = parsePhase('PHASE,RETURNING,from=2,goal=0');
  assert.equal(p.name, 'RETURNING');
  p = parsePhase('PHASE,IDLE (복귀 취소)');
  assert.equal(p.name, 'IDLE');
});

test('invalid lines return null', () => {
  assert.equal(parseStep('STEP,1,2,3'), null);
  assert.equal(parseStep('STEP,a,1,2,3'), null);
  assert.equal(parseStep('STEP,1,2,3,4,5'), null);
  assert.equal(parseStep('GUIDE,1,2,3,4'), null);
  assert.equal(parseStep(null), null);
  assert.equal(parseGuide('GUIDE,dir=x,wp=5,remain=1.0m'), null);
  assert.equal(parseGuide('GUIDE,dir=3,wp=5,remain=12.3'), null);
  assert.equal(parseGuide('STEP,1,2,3,4'), null);
  assert.equal(parsePhase('PHASE,'), null);
  assert.equal(parsePhase('PHASE'), null);
  assert.equal(parsePhase('hello'), null);
  assert.equal(parseHap('HAP,1,4'), null);
  assert.equal(parseHap('HAP,1000,GG'), null);
  assert.equal(parseHap('GUIDE,dir=1,wp=1,remain=1.0m'), null);
});

test('HAP parser', () => {
  assert.deepEqual(parseHap('HAP,1234567,04'), { tMs: 1234567, mask: 4, hex: '04' });
  assert.deepEqual(parseHap('HAP,4294967295,FF'), { tMs: 4294967295, mask: 255, hex: 'FF' });
});

test('assembler splits 20-byte chunks, CR, empty lines, overflow', () => {
  let a = new LineAssembler();
  assert.deepEqual(a.feed(b('STEP,12')), []);
  assert.deepEqual(a.feed(b('34,1.50,-2.')), []);
  assert.deepEqual(a.feed(b('00,90.0\n')), ['STEP,1234,1.50,-2.00,90.0']);

  a = new LineAssembler();
  assert.deepEqual(a.feed(b('A\r\nB\n\n\r\nC')), ['A', 'B']);
  assert.deepEqual(a.feed(b('\n')), ['C']);

  const k = b('PHASE,IDLE (복귀 취소)\n');
  for (let cut = 1; cut < k.length; cut++) {
    a = new LineAssembler();
    const r = a.feed(k.slice(0, cut));
    r.push(...a.feed(k.slice(cut)));
    assert.deepEqual(r, ['PHASE,IDLE (복귀 취소)']);
  }

  a = new LineAssembler();
  assert.deepEqual(a.feed(b(`${'x'.repeat(600)}\nOK\n`)), ['OK']);
});

test('imu format', () => {
  assert.equal(imuLine(1.023, 87.5), 'IMU 1.023 87.5');
  assert.equal(imuLine(0, 0), 'IMU 0.000 0.0');
});

test('parseHead reads HEAD,<deg> and rejects others', async () => {
  const { parseHead } = await import('../src/lineProtocol.js');
  assert.deepEqual(parseHead('HEAD,123.4'), { heading: 123.4 });
  assert.deepEqual(parseHead(' HEAD,0.0\r'), { heading: 0 });
  assert.equal(parseHead('HEAD,'), null);
  assert.equal(parseHead('HEAD,abc'), null);
  assert.equal(parseHead('HEAD,1,2'), null);
  assert.equal(parseHead('HEADOFF -15'), null);
  assert.equal(parseHead('STEP,1,0,0,90'), null);
});
