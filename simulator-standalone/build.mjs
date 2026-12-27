/** 단독 사이트 만들기: node simulator-standalone/build.mjs → simulator-standalone/dist/ (index.html이 루트)
 *  화면 코드는 dashboard-web의 것을 그대로 복사하므로 여기서 따로 고치지 않는다. */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), web = join(here, '../dashboard-web'), dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);

// index.html은 GitHub Pages의 /sim/ 기준이다. 맨 위 Jekyll 설정을 떼고 주소를 dist 안으로 바꾼다
writeFileSync(join(dist, 'index.html'), readFileSync(join(here, 'index.html'), 'utf8').replace(/^---[^]*?---\r?\n/, '').replace(/\.\.\/(dashboard-web|simulator-standalone)\//g, './'));
cpSync(join(here, 'standalone.css'), join(dist, 'standalone.css'));
for (const f of ['styles.css', 'simulator.css', 'fonts', 'assets', 'tex', 'sim', 'vendor']) cpSync(join(web, f), join(dist, f), { recursive: true });

// src는 simulator.js가 불러오는 파일만
const seen = new Set();
(function take(f) {
  if (seen.has(f) || !f.startsWith('src')) return;
  seen.add(f);
  cpSync(join(web, f), join(dist, f));
  for (const [, to] of readFileSync(join(web, f), 'utf8').matchAll(/from '(\.[^']+)'/g)) take(normalize(join(dirname(f), to)));
})(normalize('src/simulator.js'));
console.log(`dist 완성: src ${seen.size}개`);
