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

export function createBleLink({ onLine, onStatus, onWriteError }) {
  let device = null;
  let server = null;
  let rxChar = null;
  let txChar = null;
  let wantConnected = false;
  let retryTimer = null;
  const assembler = new LineAssembler();

  function status(text) {
    if (onStatus) onStatus(text);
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

  async function subscribe() {
    server = await device.gatt.connect();
    const svc = await server.getPrimaryService(SERVICE);
    rxChar = await svc.getCharacteristic(RX);
    txChar = await svc.getCharacteristic(TX);
    assembler.reset();
    await txChar.startNotifications();
    txChar.addEventListener('characteristicvaluechanged', (ev) => {
      const view = ev.target.value;
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      for (const line of assembler.feed(bytes)) onLine(line, performance.now());
    });
    await send('TRACK ON');
    await send('STATUS');
    status('연결됨');
  }

  async function retry() {
    if (!wantConnected || !device) return;
    status('재연결 중');
    try {
      await subscribe();
    } catch (err) {
      status(`재연결 실패: ${err.message || err}`);
      retryTimer = setTimeout(retry, 1000);
    }
  }

  function onDisconnected() {
    assembler.reset();
    rxChar = null;
    txChar = null;
    server = null;
    status('끊김');
    if (wantConnected) {
      retryTimer = setTimeout(retry, 400);
    }
  }

  async function send(cmd) {
    const payload = encodeCommand(cmd);
    if (!rxChar) return false;
    await enqueue(payload);
    return true;
  }

  return {
    get connected() {
      return !!(device && device.gatt && device.gatt.connected);
    },
    get deviceId() {
      return device && device.id ? device.id : null;
    },
    async connect() {
      if (!navigator.bluetooth) {
        throw new Error('이 브라우저는 Web Bluetooth를 지원하지 않습니다');
      }
      wantConnected = true;
      status('장치 선택');
      try {
        device = await navigator.bluetooth.requestDevice({
          filters: [{ name: 'ComeBackHome' }, { services: [SERVICE] }],
          optionalServices: [SERVICE],
        });
        device.addEventListener('gattserverdisconnected', onDisconnected);
        status('연결 중');
        await subscribe();
      } catch (err) {
        wantConnected = false;
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = null;
        throw err;
      }
    },
    async disconnect() {
      wantConnected = false;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      assembler.reset();
      if (device && device.gatt && device.gatt.connected) device.gatt.disconnect();
      status('해제');
    },
    send,
  };
}
