# 단독 시뮬레이터

복귀 시뮬레이터만 따로 여는 사이트다. 공개 주소: https://subniin.github.io/come-back-home/sim/ 설명과 비교표가 있는 화면은
`dashboard-web/simulator.html`에 그대로 있다. **숫자는 모두 [가정 포함]이다.** 뜻과 한계는 [../simulator/README.md](../simulator/README.md)에 있다.

화면 코드, 3D, 결과 파일은 `dashboard-web/`의 것을 함께 쓴다. 여기에는 `index.html`과 배치(`standalone.css`)만 있다.

```sh
node simulator-standalone/build.mjs                       # dist/ 만들기 (설치할 것 없음, 약 6 MB)
python -m http.server 8000 -d simulator-standalone/dist   # http://localhost:8000/
python simulator-standalone/check.py <사진 폴더>          # 창 없이 점검 (playwright와 Chrome 필요)
```

`dist/`는 저장소에 올리지 않는다. `simulator/run.sh`로 결과를 다시 계산했으면 다시 만든다.

## 배포

GitHub Pages(`main`, `/`, Jekyll)가 `index.html` 맨 위의 `permalink: /sim/`을 보고 `/sim/`에 올린다. 나머지 파일은 함께 공개된
`dashboard-web/`의 것을 그대로 읽으므로, `main`이 바뀌면 단독 화면도 저절로 바뀐다. 따로 빌드할 것이 없다.
저장소에 `.nojekyll`을 넣으면 `/sim/`이 사라지니 넣지 않는다.

배포 뒤 점검: `python simulator-standalone/check.py <사진 폴더> https://subniin.github.io/come-back-home/sim/` (먼저 `build.mjs`)

### 다른 곳에 따로 올릴 때

`dist/`는 주소의 루트(`/`)에서 바로 열린다. 저장소를 연결하면 커밋마다 새로 배포된다. 어느 곳이든 `dashboard-web/`을 함께 읽을 수 있어야 한다.

| 배포처 | Root directory | Build command | Output directory |
|---|---|---|---|
| Vercel | `simulator-standalone` (바깥 파일 포함 켬) | `vercel.json`에 있음 | `vercel.json`에 있음 |
| Cloudflare Pages, Netlify | 저장소 루트 | `node simulator-standalone/build.mjs` | `simulator-standalone/dist` |
