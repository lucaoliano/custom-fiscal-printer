import { after, afterEach, describe, it } from 'node:test';
import * as assert from 'node:assert';
import { MockBinding, type MockPortBinding } from '@serialport/binding-mock';
import { SerialTransport } from '../src/transports/serial.transport.js';
import { buildFrame } from '../src/protocol/frame.js';
import { CustomConnectionError } from '../src/errors.js';

/*
 * Test della porta seriale senza hardware: serialport reale (caricato con `import()` sotto ESM) con `MockBinding` di
 * `@serialport/binding-mock` iniettato tramite l'ultimo parametro del costruttore di `SerialTransport`.
 */

const PATH = '/dev/ROBOT';

/** Binding che delega a MockBinding e conserva la porta aperta (per leggere i byte registrati ed emettere dati). */
function capturingBinding() {
  const holder: { port?: MockPortBinding } = {};
  const binding = {
    list: () => MockBinding.list(),
    open: async (options: Parameters<typeof MockBinding.open>[0]) => {
      const port = await MockBinding.open(options);
      holder.port = port;
      return port;
    }
  };
  return { binding, holder };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('SerialTransport con serialport reale e MockBinding (ESM)', () => {
  const open: SerialTransport[] = [];
  const make = () => {
    const { binding, holder } = capturingBinding();
    const transport = new SerialTransport(PATH, 19200, 8, 'none', 1, 2000, binding);
    open.push(transport);
    return { transport, holder };
  };

  afterEach(async () => {
    await Promise.allSettled(open.splice(0).map((t) => t.close()));
    MockBinding.reset();
  });
  after(() => { MockBinding.reset(); });

  it('(a) import dinamico di serialport sotto ESM: trova la classe SerialPort', async () => {
    const mod = (await import('serialport')) as { SerialPort?: unknown; default?: { SerialPort?: unknown } };
    const cls = mod.SerialPort ?? mod.default?.SerialPort;
    assert.strictEqual(typeof cls, 'function');
  });

  it('(b) connect, write (byte registrati) e lettura di una risposta CUSTOM', async () => {
    MockBinding.createPort(PATH, { echo: false, record: true });
    const { transport, holder } = make();
    await transport.connect();
    assert.strictEqual(transport.isConnected(), true);

    const request = buildFrame('1013', 1);
    await transport.write(request);
    assert.deepStrictEqual(holder.port?.recording, request);

    const reply = buildFrame('1013TEST', 1);
    const pending = transport.read(2000, { kind: 'frame' });
    await sleep(20);
    holder.port.emitData(reply);
    const got = await pending;
    assert.strictEqual(got.toString('latin1').replace(/\0$/, ''), reply.toString('latin1').replace(/\0$/, ''));
  });

  it('(b) risposta CUSTOM DLL: ACK + dati, con request kind dll', async () => {
    MockBinding.createPort(PATH, { echo: false, record: true });
    const { transport, holder } = make();
    await transport.connect();
    const pending = transport.read(2000, { kind: 'dll', dataLength: 5, idleMs: 50 });
    await sleep(20);
    holder.port?.emitData(Buffer.concat([Buffer.from([0x06]), Buffer.from('00000', 'latin1')]));
    const got = await pending;
    assert.strictEqual(got.toString('latin1'), '\x0600000');
  });

  it('(c) close rifiuta le letture pendenti', async () => {
    MockBinding.createPort(PATH, { echo: false, record: true });
    const { transport } = make();
    await transport.connect();
    const pending = transport.read(5000, { kind: 'frame' });
    const outcome = assert.rejects(pending, (e: unknown) => e instanceof CustomConnectionError);
    await transport.close();
    await outcome;
    assert.strictEqual(transport.isConnected(), false);
  });
});
