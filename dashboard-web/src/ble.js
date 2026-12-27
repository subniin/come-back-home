import { LineAssembler } from './lineProtocol.js';

const SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

/** 기본 MTU 페이로드. 펌웨어 RxCB는 쓰기 한 번을 완성된 줄로만 보고, 여러 쓰기를 이어 붙이지 않는다. */
export const MAX_CMD_BYTES = 20;

export function encodeCommand(cmd) {
  const text = String(cmd).endsWith('\n') ? String(cmd) : `${cmd}\n`;
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_CMD_BYTES) {
    throw new Error(`명령이 ${bytes.length}바이트라 20바이트를 넘습니다. 펌웨어는 나뉜 쓰기를 한 줄로 잇지 않습니다.`);
  }
  return bytes;
}

/** 쓰기를 한 줄로 직렬화한다. 한 번 실패해도 다음 쓰기는 진행한다. */
export function createWriteQueue(writeFn, onError) {
  let tail = Promise.resolve();
  return function enqueue(payload) {
    const run = tail.then(() => writeFn(payload));
    tail = run.then(
      () => undefined,
      (err) => {
        if (onError) onError(err);
      },
    );
    return run;
  };
}

/** 장치 선택창을 사용자가 닫은 경우. 오류가 아니다. NotFoundError는 어댑터 없음 등에도 쓰이므로 메시지로만 판정한다. */
export function isUserCancel(err) {
  return !!err && /cancel/i.test(String(err.message || ''));
}

/**
 * 연결마다 세대 번호(gen)를 올린다. 해제·재연결·다른 모드 시작으로 번호가 바뀌면
 * 진행 중이던 연결은 완료 즉시 끊고, 상태나 줄을 내보내지 않는다.
 * bluetooth는 시험용 가짜를 넣을 수 있다.
 */
export function createBleLink({ onLine, onStatus, onSend, onWriteError, bluetooth }) {
  let device = null;
  let rxChar = null;
  let txChar = null;
  let txHandler = null;
  let wantConnected = false;
  let retryTimer = null;
  let gen = 0;
  let connecting = null;
  const assembler = new LineAssembler();

  function status(text) {
    if (onStatus) onStatus(text);
  }

  function clearRetry() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function dropNotify() {
    if (txChar && txHandler) txChar.removeEventListener('characteristicvaluechanged', txHandler);
    txHandler = null;
    txChar = null;
    rxChar = null;
    assembler.reset();
  }

  const enqueue = createWriteQueue(
    async (payload) => {
      if (!rxChar) throw new Error('ESP32에 연결되지 않았습니다');
      if (rxChar.writeValueWithoutResponse) await rxChar.writeValueWithoutResponse(payload);
      else await rxChar.writeValue(payload);
    },
    (err) => {
      if (onWriteError) onWriteError(err);
    },
  );

  async function send(cmd) {
    const payload = encodeCommand(cmd);
    if (!rxChar) return false;
    if (onSend) onSend(cmd);
    await enqueue(payload);
    return true;
  }

  /** 세대가 무효가 됐으면 true. 이 경우 GATT를 끊고 알림을 정리한다. */
  function stale(myGen, dev) {
    if (myGen === gen) return false;
    dropNotify();
    if (dev && dev.gatt && dev.gatt.connected) dev.gatt.disconnect();
    return true;
  }

  async function subscribe(myGen) {
    const dev = device;
    const server = await dev.gatt.connect();
    if (stale(myGen, dev)) return false;
    const svc = await server.getPrimaryService(SERVICE);
    if (stale(myGen, dev)) return false;
    const rx = await svc.getCharacteristic(RX);
    const tx = await svc.getCharacteristic(TX);
    if (stale(myGen, dev)) return false;
    dropNotify();
    await tx.startNotifications();
    if (stale(myGen, dev)) return false;
    rxChar = rx;
    txChar = tx;
    txHandler = (ev) => {
      if (myGen !== gen) return;
      const view = ev.target.value;
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      for (const line of assembler.feed(bytes)) onLine(line, performance.now());
    };
    tx.addEventListener('characteristicvaluechanged', txHandler);
    // 연결됨을 먼저 알려야 STATUS 응답이 연결 처리보다 앞서 도착하지 않는다.
    status('연결됨');
    await send('TRACK ON');
    await send('STATUS');
    return true;
  }

  async function retry(myGen) {
    retryTimer = null;
    if (myGen !== gen || !wantConnected || !device) return;
    status('재연결 중');
    try {
      await subscribe(myGen);
    } catch (err) {
      if (myGen !== gen) return;
      status(`재연결 실패: ${err.message || err}`);
      retryTimer = setTimeout(() => retry(myGen), 1000);
    }
  }

  function makeOnDisconnected(myGen, dev) {
    return () => {
      if (myGen !== gen || dev !== device) return;
      dropNotify();
      status('끊김');
      clearRetry();
      if (wantConnected) retryTimer = setTimeout(() => retry(myGen), 400);
    };
  }

  async function doConnect() {
    const bt = bluetooth || (typeof navigator !== 'undefined' ? navigator.bluetooth : null);
    if (!bt) throw new Error('이 브라우저는 Web Bluetooth를 지원하지 않습니다');
    gen += 1;
    const myGen = gen;
    clearRetry();
    wantConnected = true;
    status('장치 선택');
    try {
      const picked = await bt.requestDevice({
        filters: [{ name: 'ComeBackHome' }, { services: [SERVICE] }],
        optionalServices: [SERVICE],
      });
      if (myGen !== gen) {
        return;
      }
      if (device && device !== picked) {
        dropNotify();
        if (device.gatt && device.gatt.connected) device.gatt.disconnect();
      }
      device = picked;
      device.addEventListener('gattserverdisconnected', makeOnDisconnected(myGen, device));
      status('연결 중');
      await subscribe(myGen);
    } catch (err) {
      if (myGen === gen) {
        wantConnected = false;
        clearRetry();
        if (isUserCancel(err)) status('연결 안 됨');
      }
      if (myGen !== gen || isUserCancel(err)) return;
      throw err;
    }
  }

  return {
    get connected() {
      return !!(device && device.gatt && device.gatt.connected && rxChar);
    },
    get busy() {
      return !!connecting;
    },
    get deviceId() {
      return device && device.id ? device.id : null;
    },
    /** 연결 중이거나 이미 연결됐으면 새로 시작하지 않는다. */
    connect() {
      if (connecting) return connecting;
      if (this.connected) return Promise.resolve();
      const p = doConnect().finally(() => {
        if (connecting === p) connecting = null;
      });
      connecting = p;
      return p;
    },
    async disconnect() {
      gen += 1;
      wantConnected = false;
      clearRetry();
      dropNotify();
      if (device && device.gatt && device.gatt.connected) device.gatt.disconnect();
      connecting = null;
      status('해제');
    },
    send,
  };
}
