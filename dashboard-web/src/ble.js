import { LineAssembler } from './lineProtocol.js';

const SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

export function createBleLink({ onLine, onStatus }) {
  let device = null;
  let server = null;
  let rxChar = null;
  let txChar = null;
  let wantConnected = false;
  let retryTimer = null;
  const assembler = new LineAssembler();
  const encoder = new TextEncoder();

  function status(text) {
    if (onStatus) onStatus(text);
  }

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

  return {
    get connected() {
      return !!(device && device.gatt && device.gatt.connected);
    },
    async connect() {
      if (!navigator.bluetooth) {
        throw new Error('이 브라우저는 Web Bluetooth를 지원하지 않습니다');
      }
      wantConnected = true;
      status('장치 선택');
      device = await navigator.bluetooth.requestDevice({
        filters: [{ name: 'ComeBackHome' }, { services: [SERVICE] }],
        optionalServices: [SERVICE],
      });
      device.addEventListener('gattserverdisconnected', onDisconnected);
      status('연결 중');
      await subscribe();
    },
    async disconnect() {
      wantConnected = false;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      assembler.reset();
      if (device && device.gatt && device.gatt.connected) device.gatt.disconnect();
      status('해제');
    },
    async send(cmd) {
      if (!rxChar) return false;
      const payload = encoder.encode(cmd.endsWith('\n') ? cmd : `${cmd}\n`);
      if (rxChar.writeValueWithoutResponse) await rxChar.writeValueWithoutResponse(payload);
      else await rxChar.writeValue(payload);
      return true;
    },
  };
}
