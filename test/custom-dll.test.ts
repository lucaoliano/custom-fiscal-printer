import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as net from 'node:net';
import { CustomFiscalPrinter } from '../src/client/fiscal-printer.js';
import { MockTransport } from '../src/transports/mock.transport.js';
import { buildFrame, calculateChecksum, parseRequest } from '../src/protocol/frame.js';
import { CUSTOM_DLL_RESPONSE_LENGTHS, buildResponseTable, parseCommandCfg } from '../src/protocol/custom-dll.js';
import { CustomFiscalError, CustomProtocolError, CustomTimeoutError } from '../src/errors.js';

const ACK = 0x06;
const NAK = 0x15;
const ack = (data: string) => Buffer.concat([Buffer.from([ACK]), Buffer.from(data, 'latin1')]);
const nak = (code: number) => Buffer.from([NAK, ...Buffer.from(`ERR${String(code).padStart(2, '0')}`)]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Server TCP locale: per ogni richiesta (frame STX..ETX) chiama `onRequest` con il comando. */
async function startServer(onRequest: (cmd: string, s: net.Socket, seq: number) => void) {
  const requests: string[] = [];
  const raws: Buffer[] = [];
  const srv = net.createServer((s) => {
    let acc = Buffer.alloc(0);
    s.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      for (;;) {
        const etx = acc.indexOf(0x03);
        if (etx === -1) return;
        const req = acc.subarray(0, etx + 1);
        acc = acc.subarray(etx + 1);
        raws.push(req);
        const cmd = parseRequest(req).command;
        requests.push(cmd);
        onRequest(cmd, s, requests.length);
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => { r(); }));
  const port = (srv.address() as net.AddressInfo).port;
  return { port, requests, raws, close: () => srv.close() };
}

function makePrinter(port: number, extra: Record<string, unknown> = {}) {
  const warnings: { msg: string; meta?: any }[] = [];
  const p = new CustomFiscalPrinter(
    { type: 'tcp', host: '127.0.0.1', port },
    {
      protocol: 'custom-dll',
      statusPolling: false,
      identifyOnConnect: false,
      autoIdentify: false,
      documentStateChecks: false,
      logger: { warn: (msg, meta) => warnings.push({ msg, meta }) },
      ...extra
    }
  );
  return { p, warnings };
}

describe('CUSTOM DLL: tabella e Command.cfg', () => {
  it('parseCommandCfg: commenti, CRLF, tab, FALSE, tab finale, righe malformate', () => {
    const cfg =
      '// commento\r\n1001\t10\t3000\t25\r\n\r\n1511\t37\t3000\t160\t\r\n1002   36  3000  FALSE\r\n' +
      'xx01\t5\t1\t1\r\n1003\tabc\t1\t1\r\n1004\t-3\t1\t1\r\n12\t4\t1\t1\r\n1005\r\n';
    assert.deepStrictEqual(parseCommandCfg(cfg), { '1001': 10, '1511': 37, '1002': 36 });
  });

  it('valori attesi nella tabella interna', () => {
    const t = CUSTOM_DLL_RESPONSE_LENGTHS;
    assert.deepStrictEqual(
      [t['1013'], t['1511'], t['7101'], t['8008'], t['1015'], t['2002'], t['1109'], t['1010'], t['1011'], t['1012'], t['1003']],
      [33, 37, 1, 12, 26, 4, 5, 11, 2, 1, 61]
    );
    assert.strictEqual(t['1014'], undefined);
  });

  it('priorità: commandTable (stringa e oggetto) > tabella interna; sconosciuto = non noto', () => {
    assert.strictEqual(buildResponseTable()['1013'], 33);
    assert.strictEqual(buildResponseTable('1013\t40\t3000\t25')['1013'], 40);
    assert.strictEqual(buildResponseTable({ '1013': 29, '1014': 4 })['1013'], 29);
    assert.strictEqual(buildResponseTable({ '1014': 4 })['1014'], 4);
    assert.strictEqual(buildResponseTable({ '1014': 4 })['1517'], undefined);
  });
});

describe('CUSTOM DLL: frame di richiesta', () => {
  it('1109 con contatore 00 e senza NUL', () => {
    const cks = calculateChecksum('00' + '0' + '1109');
    const f = buildFrame('1109', 0, '0', { trailingNul: false });
    assert.strictEqual(cks, '47');
    assert.deepStrictEqual([...f], [0x02, 0x30, 0x30, 0x30, 0x31, 0x31, 0x30, 0x39, ...Buffer.from(cks), 0x03]);
    // il frame CUSTOM resta con il NUL
    assert.strictEqual(buildFrame('1109', 1)[buildFrame('1109', 1).length - 1], 0x00);
  });
});

describe('CUSTOM DLL: lettura su TCP', () => {
  it('ACK + dati in più chunk', async () => {
    const srv = await startServer((cmd, s) => {
      s.write(Buffer.from([ACK]));
      setTimeout(() => s.write('00'), 20);
      setTimeout(() => s.write('0'), 40);
      setTimeout(() => s.write('01'), 60);
    });
    const { p, warnings } = makePrinter(srv.port);
    await p.connect();
    const r = await p.executeCommand('1109', 2000);
    assert.strictEqual(r.data, '00001');
    assert.strictEqual(r.isError, false);
    assert.strictEqual(r.counter, undefined);
    assert.strictEqual(r.checksumValid, undefined);
    assert.strictEqual(warnings.length, 0);
    // richiesta senza NUL, contatore 00
    assert.deepStrictEqual([...srv.raws[0]!], [...buildFrame('1109', 0, '0', { trailingNul: false })]);
    await p.disconnect();
    srv.close();
  });

  it('dati più corti del previsto: chiusura dopo idleMs e avviso', async () => {
    const srv = await startServer((_c, s) => s.write(ack('123')));
    const { p, warnings } = makePrinter(srv.port, { dllIdleMs: 60 });
    await p.connect();
    const t0 = Date.now();
    const r = await p.executeCommand('1109', 3000);
    assert.strictEqual(r.data, '123');
    assert.ok(Date.now() - t0 < 1500);
    const w = warnings.find((x) => x.msg.includes('Lunghezza risposta diversa'));
    assert.deepStrictEqual(w?.meta, { command: '1109', expected: 5, received: 3 });
    await p.disconnect();
    srv.close();
  });

  it('non strict: risposta spezzata con pausa > dllIdleMs viene troncata', async () => {
    const srv = await startServer((_c, s) => {
      s.write(ack('000'));
      setTimeout(() => s.write('01'), 300);
    });
    const { p } = makePrinter(srv.port, { dllIdleMs: 60 });
    await p.connect();
    const r = await p.executeCommand('1109', 3000);
    assert.strictEqual(r.data, '000');
    await p.disconnect();
    srv.close();
  });

  it('strict: risposta spezzata con pausa > dllIdleMs -> risposta completa', async () => {
    const srv = await startServer((_c, s) => {
      s.write(ack('000'));
      setTimeout(() => s.write('01'), 300);
    });
    const { p, warnings } = makePrinter(srv.port, { dllIdleMs: 60, dllStrictLength: true });
    await p.connect();
    const r = await p.executeCommand('1109', 3000);
    assert.strictEqual(r.data, '00001');
    assert.strictEqual(warnings.length, 0);
    await p.disconnect();
    srv.close();
  });

  it('strict: risposta corta -> CustomTimeoutError con command, dopo ~timeout', async () => {
    const srv = await startServer((_c, s) => s.write(ack('123')));
    const { p } = makePrinter(srv.port, { dllIdleMs: 60, dllStrictLength: true });
    await p.connect();
    const t0 = Date.now();
    await assert.rejects(
      () => p.executeCommand('1109', 600),
      (e: unknown) => {
        assert.ok(e instanceof CustomTimeoutError);
        assert.strictEqual(e.command, '1109');
        assert.match(e.message, /attesi 5 byte.*ricevuti 3.*06313233/);
        return true;
      }
    );
    assert.ok(Date.now() - t0 >= 500);
    await p.disconnect();
    srv.close();
  });

  it('strict: lunghezza non nota -> chiusura per pausa come prima', async () => {
    const srv = await startServer((_c, s) => s.write(ack('abc')));
    const { p } = makePrinter(srv.port, { dllIdleMs: 60, dllStrictLength: true });
    await p.connect();
    const r = await p.executeCommand('9876', 3000);
    assert.strictEqual(r.data, 'abc');
    await p.disconnect();
    srv.close();
  });

  it('strict: NAK ERR16 invariato', async () => {
    const srv = await startServer((_c, s) => s.write(nak(16)));
    const { p } = makePrinter(srv.port, { dllStrictLength: true });
    await p.connect();
    await assert.rejects(
      () => p.executeCommand('1109', 3000),
      (e: unknown) => e instanceof CustomFiscalError && e.code === 16
    );
    await p.disconnect();
    srv.close();
  });

  it('ACK subito e dati dopo 500 ms: non chiude dopo il solo ACK', async () => {
    const srv = await startServer((_c, s) => {
      s.write(Buffer.from([ACK]));
      setTimeout(() => s.write('00001'), 500);
    });
    const { p } = makePrinter(srv.port, { dllIdleMs: 150 });
    await p.connect();
    const r = await p.executeCommand('1109', 3000);
    assert.strictEqual(r.data, '00001');
    await p.disconnect();
    srv.close();
  });

  it('dati più lunghi: eccedenza scartata, il comando successivo legge la propria risposta', async () => {
    const srv = await startServer((cmd, s) => {
      if (cmd === '1109') s.write(ack('00001' + 'EXTRA'));
      else s.write(ack('Z'));
    });
    const { p, warnings } = makePrinter(srv.port);
    await p.connect();
    const a = await p.executeCommand('1109', 2000);
    assert.strictEqual(a.data, '00001');
    await sleep(30);
    const b = await p.executeCommand('1012', 2000);
    assert.strictEqual(b.data, 'Z');
    assert.strictEqual(warnings.length, 0);
    await p.disconnect();
    srv.close();
  });

  it('comando senza lunghezza: dati letti fino a pausa, ACK solo = vuoto, avviso una volta sola', async () => {
    let n = 0;
    const srv = await startServer((_c, s) => s.write(++n === 1 ? ack('abc') : ack('')));
    const { p, warnings } = makePrinter(srv.port, { dllIdleMs: 50 });
    await p.connect();
    assert.strictEqual((await p.executeCommand('9876', 2000)).data, 'abc');
    assert.strictEqual((await p.executeCommand('9876', 2000)).data, '');
    assert.strictEqual(warnings.filter((w) => w.msg.includes('non nota')).length, 1);
    await p.disconnect();
    srv.close();
  });

  it('NAK ERR16 -> CustomFiscalError code 16 PAPER_EMPTY', async () => {
    const srv = await startServer((_c, s) => s.write(nak(16)));
    const { p } = makePrinter(srv.port, { dllIdleMs: 50 });
    await p.connect();
    await assert.rejects(p.executeCommand('1109', 2000), (e: any) => {
      assert.ok(e instanceof CustomFiscalError);
      assert.strictEqual(e.code, 16);
      assert.strictEqual(e.kind, 'PAPER_EMPTY');
      return true;
    });
    await p.disconnect();
    srv.close();
  });

  it('ERR99: viene inviato 1015 per il codice esteso', async () => {
    const srv = await startServer((cmd, s) => s.write(cmd === '1015' ? ack('ERR012'.padEnd(26, ' ')) : nak(99)));
    const { p } = makePrinter(srv.port);
    await p.connect();
    await assert.rejects(p.executeCommand('1109', 2000), (e: any) => e instanceof CustomFiscalError && e.code === 99);
    assert.deepStrictEqual(srv.requests, ['1109', '1015']);
    await p.disconnect();
    srv.close();
  });

  it('risposta con STX in modalità dll: errore con suggestedProtocol custom', async () => {
    const srv = await startServer((_c, s) => s.write(buildFrame('0000', 0)));
    const { p } = makePrinter(srv.port);
    await p.connect();
    await assert.rejects(p.executeCommand('1109', 2000), (e: any) => {
      assert.ok(e instanceof CustomProtocolError);
      assert.strictEqual(e.suggestedProtocol, 'custom');
      return true;
    });
    await p.disconnect();
    srv.close();
  });

  it('primo byte inatteso: errore di formato', async () => {
    const srv = await startServer((_c, s) => s.write(Buffer.from([0x41, 0x42])));
    const { p } = makePrinter(srv.port);
    await p.connect();
    await assert.rejects(p.executeCommand('1109', 2000), (e: any) => e instanceof CustomProtocolError && e.message.includes('4142'));
    await p.disconnect();
    srv.close();
  });

  it('modalità custom con risposta ACK+dati senza STX: BAD PRINTER PROTOCOL senza attendere il timeout', async () => {
    const srv = await startServer((_c, s) => s.write(ack('00001')));
    const p = new CustomFiscalPrinter(
      { type: 'tcp', host: '127.0.0.1', port: srv.port },
      { statusPolling: false, identifyOnConnect: false, autoIdentify: false }
    );
    await p.connect();
    const t0 = Date.now();
    await assert.rejects(p.executeCommand('1109', 8000), (e: any) => {
      assert.ok(e instanceof CustomProtocolError);
      assert.match(e.message, /BAD PRINTER PROTOCOL/);
      assert.strictEqual(e.suggestedProtocol, 'custom-dll');
      return true;
    });
    assert.ok(Date.now() - t0 < 3000);
    await p.disconnect();
    srv.close();
  });

  it('modalità custom: byte non incorniciati senza ACK iniziale -> BAD PRINTER PROTOCOL alla scadenza', async () => {
    const srv = await startServer((_c, s) => s.write(Buffer.from('xyz')));
    const p = new CustomFiscalPrinter(
      { type: 'tcp', host: '127.0.0.1', port: srv.port },
      { statusPolling: false, identifyOnConnect: false, autoIdentify: false }
    );
    await p.connect();
    await assert.rejects(p.executeCommand('1109', 400), (e: any) => e instanceof CustomProtocolError && e.suggestedProtocol === 'custom-dll');
    await p.disconnect();
    srv.close();
  });
});

describe('CUSTOM DLL: client con mock', () => {
  const realistic = (cmd: string) => {
    if (cmd === '1013') return { data: 'Q3X-F RT Rel. 14.03.75'.padEnd(33, ' ') };
    if (cmd === '1014') return { data: '1?00' };
    if (cmd === '1511') return { data: '0'.repeat(25) + '1' + '0'.repeat(11) };
    if (cmd === '1109') return { data: '00000' };
    return { data: '' };
  };

  it('connect + identify + getRTStatus', async () => {
    const m = new MockTransport(realistic, { protocol: 'custom-dll' });
    const warnings: string[] = [];
    const p = new CustomFiscalPrinter(m, {
      protocol: 'custom-dll',
      statusPolling: false,
      logger: { warn: (msg) => warnings.push(msg) }
    });
    await p.connect();
    const caps = await p.identify();
    assert.strictEqual(caps.rxPrinter, true);
    assert.strictEqual(caps.rtInService, true);
    const rt = await p.getRTStatus();
    assert.strictEqual(rt.isRT, true);
    assert.strictEqual(rt.inService, true);
    assert.ok(m.sentCommands.includes('1511'));
    // richieste senza NUL e con contatore 00
    assert.ok(m.sentFrames.every((f) => f[f.length - 1] === 0x03 && f.subarray(1, 3).toString() === '00'));
    assert.deepStrictEqual(warnings.filter((w) => w.includes('Lunghezza risposta diversa')), []);
    await p.disconnect();
  });

  it('1511 vuoto: avviso sullo stato RT (una sola volta)', async () => {
    const m = new MockTransport((cmd) => (cmd === '1511' ? { data: '' } : { data: '' }), { protocol: 'custom-dll' });
    const warnings: string[] = [];
    const p = new CustomFiscalPrinter(m, {
      protocol: 'custom-dll',
      statusPolling: false,
      identifyOnConnect: false,
      logger: { warn: (msg) => warnings.push(msg) }
    });
    await p.connect();
    const rt = await p.getRTStatus();
    assert.strictEqual(rt.inService, false);
    await p.getRTStatus();
    const w = warnings.filter((x) => x.includes('1511 vuoto'));
    assert.strictEqual(w.length, 1);
    assert.match(w[0]!, /stato RT/);
    await p.disconnect();
  });
});
