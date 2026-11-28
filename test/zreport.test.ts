import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import { CustomFiscalPrinter } from '../src/client/fiscal-printer.js';
import { MockTransport, type MockHandler } from '../src/transports/mock.transport.js';
import { CustomOperationNotAllowedError } from '../src/errors.js';

// 1014 -> modello 0x20, sottomodello 0x01 = Fusion (RXPrinterTiny); '1=01' -> 0x1D = BIG 3 (log reale)
const FUSION_1014 = '2001';
const BIG3_1014 = '1=01';
const IDENT = ['1013', '1014', '1511'];

function setup(model1014: string, opts: Record<string, unknown> = {}) {
  const handler: MockHandler = (cmd) => (cmd === '1014' ? { data: model1014 } : { data: '' });
  const mock = new MockTransport(handler);
  const printer = new CustomFiscalPrinter(mock, {
    statusPolling: false,
    identifyOnConnect: false,
    pendingOperationDelayMs: 0,
    ...opts
  });
  const calls: [string, number][] = [];
  const orig = printer.executeCommand.bind(printer);
  // eslint-disable-next-line @typescript-eslint/no-useless-default-assignment -- il default 8000 e' parte del contratto: i chiamanti interni omettono timeoutMs
  printer.executeCommand = async (command: string, timeoutMs = 8000) => {
    calls.push([command, timeoutMs]);
    return orig(command, timeoutMs);
  };
  const cmds = () => calls.map((c) => c[0]).filter((c) => !IDENT.includes(c));
  return { mock, printer, calls, cmds };
}

describe('printZReport: ramo standard (non Fusion)', () => {
  it('invia 2002 (180 s) e poi attende 1513', async () => {
    const { printer, calls, cmds } = setup(BIG3_1014);
    await printer.connect();
    await printer.printZReport();
    assert.deepStrictEqual(cmds(), ['2002', '1513']);
    assert.strictEqual(calls.find((c) => c[0] === '2002')?.[1], 180000);
  });

  it('con PostLine invia 20021 + descrizione dinamica troncata a 22 e azzera PostLine', async () => {
    const { printer, cmds, calls } = setup(BIG3_1014);
    await printer.connect();
    printer.setPostLine('Chiusura cassa numero 1 turno serale');
    await printer.printZReport();
    assert.deepStrictEqual(cmds(), ['20021' + '22' + 'Chiusura cassa numero ', '1513']);
    calls.length = 0;
    await printer.printZReport();
    assert.deepStrictEqual(cmds(), ['2002', '1513']);
  });

  it('PostLine viene azzerato anche se lo Z fallisce', async () => {
    const handler: MockHandler = (cmd) =>
      cmd === '1014' ? { data: BIG3_1014 } : cmd.startsWith('2002') ? { error: 16 } : { data: '' };
    const mock = new MockTransport(handler);
    const printer = new CustomFiscalPrinter(mock, { statusPolling: false, identifyOnConnect: false, pendingOperationDelayMs: 0, errorPolicy: 'strict' });
    await printer.connect();
    printer.setPostLine('riga');
    await assert.rejects(() => printer.printZReport());
    mock.sentCommands.length = 0;
    await assert.rejects(() => printer.printZReport());
    assert.ok(mock.sentCommands.includes('2002'));
  });
});

describe('printZReport: Fusion (RXPrinterTiny)', () => {
  it('senza fusionZReport lancia 114/208 come Java (CeJRTZDll non caricata) e non invia 2002', async () => {
    const { printer, cmds } = setup(FUSION_1014);
    await printer.connect();
    await assert.rejects(
      () => printer.printZReport(),
      (e: unknown) => e instanceof CustomOperationNotAllowedError && e.jposCode === 114 && e.extendedJposCode === 208
    );
    assert.deepStrictEqual(cmds(), []);
  });

  it('chiude la connessione, chiama l\'utility, riapre, legge lo stato (1109) e attende 1513', async () => {
    let connectedDuringHook: boolean | undefined;
    const { mock, printer, cmds } = setup(FUSION_1014, {
      fusionZReport: async () => {
        connectedDuringHook = mock.isConnected();
        return 0;
      }
    });
    await printer.connect();
    await printer.printZReport();
    assert.strictEqual(connectedDuringHook, false);
    assert.strictEqual(mock.isConnected(), true);
    assert.deepStrictEqual(cmds(), ['1109', '1513']);
  });

  it('codice negativo: errore 114/208, connessione comunque riaperta', async () => {
    const { mock, printer, cmds } = setup(FUSION_1014, { fusionZReport: async () => -3 });
    await printer.connect();
    await assert.rejects(
      () => printer.printZReport(),
      (e: unknown) => e instanceof CustomOperationNotAllowedError && e.extendedJposCode === 208 && e.message.includes('-3')
    );
    assert.strictEqual(mock.isConnected(), true);
    assert.deepStrictEqual(cmds(), []);
  });

  it('eccezione dell\'utility: propagata, connessione riaperta', async () => {
    const { mock, printer } = setup(FUSION_1014, {
      fusionZReport: async () => {
        throw new Error('COM non registrato');
      }
    });
    await printer.connect();
    await assert.rejects(() => printer.printZReport(), /COM non registrato/);
    assert.strictEqual(mock.isConnected(), true);
  });
});
