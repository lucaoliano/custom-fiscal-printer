import { describe, it } from 'node:test';
import * as assert from 'node:assert';
import { buildFrame, parseResponse } from '../src/protocol/frame.js';

/*
 * Frame reali catturati dal driver JavaPOS CUSTOMJPOSF 3.00 (Windows, CeJFDll64 + CeNComLayer64, Ethernet porta 9100)
 * su una BIG 3 Rel. 5.02 e una X-KUBE F Rel. 4.80. Il log riporta il contenuto ASCII del frame tra STX ed ETX:
 * in scrittura il driver aggiunge NUL dopo ETX, in lettura la stampante antepone ACK.
 * Esclusi i frame `1511`, che contengono la matricola del dispositivo.
 */
const WRITES = [
  '0103016095',                                             // 30160 modo buffer off
  '020101343',                                              // 1013 firmware
  '030101445',                                              // 1014 modello
  '050110952',                                              // 1109 sensori
  '060101145',                                              // 1011 stato documento
  '130101244',                                              // 1012
  '140101043',                                              // 1010 giornata fiscale
  '1707102002',                                             // 71020
  '240100346',                                              // 1003 totale
  '39050010000000038',                                      // 5001…
  '2503301100000100000122Articolo test1        000000100072', // 3301 vendita
  '370300701000000000010078',                               // 3007 pagamento
  '3603002117This is a message65',                          // 3002 messaggio
  '8503019081234567886'                                     // 3019 codice lotteria
];

const READS: { raw: string; error?: number }[] = [
  { raw: '010301647' },
  { raw: '0201013BIG 3 Rel. 5.02              82' },
  { raw: '5501013X-KUBE F Rel. 4.80              32' },
  { raw: '03010141=0152' },
  { raw: '19011090000097' },
  { raw: '28010100000001100078' },
  { raw: '3703007-00000000033' },
  { raw: '180710255' },
  { raw: '270330152' },
  { raw: '310ERR4485', error: 44 },
  { raw: '390ERR4493', error: 44 }
];

const frameOut = (ascii: string) => Buffer.concat([Buffer.from([0x02]), Buffer.from(ascii, 'latin1'), Buffer.from([0x03, 0x00])]);
const frameIn = (ascii: string) => Buffer.concat([Buffer.from([0x06, 0x02]), Buffer.from(ascii, 'latin1'), Buffer.from([0x03])]);

describe('Traffico reale del driver JavaPOS (protocollo CUSTOM)', () => {
  for (const w of WRITES) {
    it(`buildFrame produce gli stessi byte di Java: ${w}`, () => {
      const counter = parseInt(w.substring(0, 2), 10);
      const command = w.substring(3, w.length - 2);
      assert.deepStrictEqual(buildFrame(command, counter), frameOut(w));
    });
  }

  for (const r of READS) {
    it(`parseResponse legge la risposta reale: ${r.raw}`, () => {
      const buf = frameIn(r.raw);
      // la stampante antepone ACK: il client lo scarta prima del parsing
      const p = parseResponse(buf.subarray(1));
      assert.strictEqual(p.complete, true);
      assert.strictEqual(p.checksumValid, true);
      assert.strictEqual(p.counter, parseInt(r.raw.substring(0, 2), 10));
      if (r.error !== undefined) {
        assert.strictEqual(p.isError, true);
        assert.strictEqual(p.errorCode, r.error);
      } else {
        assert.strictEqual(p.isError, false);
        assert.strictEqual(p.data, r.raw.substring(7, r.raw.length - 2));
      }
    });
  }
});
