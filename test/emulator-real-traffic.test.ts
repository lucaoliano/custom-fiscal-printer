import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import { dllReplyBytes, EmulatedPrinter, replyFrame } from '../src/emulator/index.js';
import { CUSTOM_DLL_RESPONSE_LENGTHS, commandKey } from '../src/protocol/custom-dll.js';
import { parseResponse } from '../src/protocol/frame.js';

/*
 * L'emulatore a confronto col traffico reale del driver JavaPOS (le stesse catture di test/real-traffic.test.ts:
 * CUSTOMJPOSF 3.00, BIG 3 Rel. 5.02 e X-KUBE F Rel. 4.80, Ethernet 9100, protocollo CUSTOM).
 *
 * Ogni richiesta reale è data all'emulatore e la risposta è confrontata col frame catturato (contatore, ident, eco del
 * comando, dati, checksum), tranne i campi che dipendono dall'esemplare o dal momento:
 *  - modello e firmware (`1013`, `1014`): l'emulatore si identifica come un'altra stampante (RX), non come la BIG 3;
 *  - byte 6 di `1010`: vale '1' nella cattura e il suo significato non è noto;
 *  - risposta `ERR44` a `5001`: dipende dallo stato della stampante in quel momento, non dal comando;
 *  - data/ora, numeratori e matricola: nessuna delle risposte confrontate qui li contiene (`1511`, con la matricola,
 *    è stato escluso dalla cattura).
 */

/** Frame di risposta come ASCII tra STX ed ETX (come nel log del driver Java). */
function ascii(emu: EmulatedPrinter, command: string, counter: number): string {
  const frame = replyFrame(emu.handle(command), counter, command);
  return frame.subarray(1, frame.length - 2).toString('latin1');
}

const replyOf = (raw: string) => parseResponse(Buffer.concat([Buffer.from([0x02]), Buffer.from(raw, 'latin1'), Buffer.from([0x03])]));

describe('emulatore contro il traffico reale del driver Java (CUSTOM)', () => {
  // coppie richiesta/risposta con la stessa risposta attesa byte per byte
  const exact: { name: string; command: string; counter: number; real: string }[] = [
    { name: '30160 (modo buffer off): eco 3016, nessun dato', command: '30160', counter: 1, real: '010301647' },
    { name: '71020 (reset): eco 7102', command: '71020', counter: 18, real: '180710255' },
    {
      name: '3301 vendita su reparto: eco 3301, nessun dato',
      command: '3301100000100000122Articolo test1        0000001000',
      counter: 27,
      real: '270330152'
    },
    { name: '1109 sensori: cinque cifre a zero', command: '1109', counter: 19, real: '19011090000097' }
  ];
  for (const x of exact) {
    it(`risposta identica: ${x.name}`, () => {
      const emu = new EmulatedPrinter();
      assert.strictEqual(ascii(emu, x.command, x.counter), x.real);
      assert.deepStrictEqual(emu.unknownCommands, []);
    });
  }

  it('1010 stato fiscale: 11 caratteri, uguale alla cattura tranne il byte 6 (significato ignoto)', () => {
    const real = replyOf('28010100000001100078');
    const emu = replyOf(ascii(new EmulatedPrinter(), '1010', 28));
    assert.strictEqual(emu.checksumValid, true);
    assert.strictEqual(emu.data.length, real.data.length);
    assert.strictEqual(emu.data.length, CUSTOM_DLL_RESPONSE_LENGTHS['1010']);
    const without6 = (s: string) => s.slice(0, 6) + s.slice(7);
    assert.strictEqual(without6(emu.data), without6(real.data));
    assert.strictEqual(emu.statusBytes, '1010', 'eco del comando');
  });

  it('1013 e 1014: stessa struttura (eco, testo del firmware, codice modello a 4 caratteri); i valori sono quelli di un altro modello', () => {
    const fw = replyOf(ascii(new EmulatedPrinter(), '1013', 2));
    const realFw = replyOf('0201013BIG 3 Rel. 5.02              82');
    assert.strictEqual(fw.statusBytes, realFw.statusBytes);
    assert.strictEqual(fw.checksumValid, true);
    assert.match(fw.data, /^[ -~]+$/);

    const model = replyOf(ascii(new EmulatedPrinter(), '1014', 3));
    const realModel = replyOf('03010141=0152');
    assert.strictEqual(model.statusBytes, realModel.statusBytes);
    assert.strictEqual(model.data.length, realModel.data.length);
  });

  it('errore ERRnn: stesso frame della cattura (5001 con ERR44)', () => {
    const emu = new EmulatedPrinter();
    emu.inject('5001', { kind: 'error', code: 44 });
    assert.strictEqual(ascii(emu, '500100000000', 39), '390ERR4493');
  });

  it('3007 pagamento: la cattura ha 10 caratteri di dati (-000000000) dopo l’eco; l’emulatore risponde allo stesso modo', () => {
    const emu = new EmulatedPrinter();
    emu.handle('71020');
    emu.handle('3301100000100000122Articolo test1        0000001000');
    assert.strictEqual(replyOf(ascii(emu, '3007010000000000100', 37)).data, '-000000000');
  });
});

describe('emulatore CUSTOM DLL: lunghezze della tabella contro le risposte reali', () => {
  const real: { command: string; data: string }[] = [
    { command: '1109', data: '00000' },
    { command: '1010', data: '00000011000' }
  ];
  for (const r of real) {
    it(`${r.command}: i dati reali hanno la lunghezza della tabella e l'emulatore produce la stessa lunghezza`, () => {
      assert.strictEqual(r.data.length, CUSTOM_DLL_RESPONSE_LENGTHS[commandKey(r.command)]);
      const emu = new EmulatedPrinter({ protocol: 'custom-dll' });
      assert.strictEqual(dllReplyBytes(emu.handle(r.command), r.command).length, 1 + r.data.length);
    });
  }

  it('3007: i 10 caratteri della cattura (-000000000) sono la lunghezza della tabella', () => {
    assert.strictEqual('-000000000'.length, CUSTOM_DLL_RESPONSE_LENGTHS['3007']);
  });

  it('3007 in DLL: ACK + i 10 caratteri della cattura', () => {
    const emu = new EmulatedPrinter({ protocol: 'custom-dll' });
    emu.handle('71020');
    emu.handle('3301100000100000122Articolo test1        0000001000');
    assert.strictEqual(dllReplyBytes(emu.handle('3007010000000000100'), '3007').toString('latin1'), '\x06-000000000');
  });

  it('1109 in DLL: ACK + gli stessi cinque caratteri della cattura', () => {
    const emu = new EmulatedPrinter({ protocol: 'custom-dll' });
    assert.strictEqual(dllReplyBytes(emu.handle('1109'), '1109').toString('latin1'), '\x0600000');
  });

  it('osservazione: 1013 reale è lungo 29 (BIG 3) e 32 (X-KUBE F) in CUSTOM, la tabella DLL dice 33', () => {
    const lengths = ['0201013BIG 3 Rel. 5.02              82', '5501013X-KUBE F Rel. 4.80              32'].map((raw) => replyOf(raw).data.length);
    assert.deepStrictEqual(lengths, [29, 32]);
    assert.strictEqual(CUSTOM_DLL_RESPONSE_LENGTHS['1013'], 33);
  });
});
