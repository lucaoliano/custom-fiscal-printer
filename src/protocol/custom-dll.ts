/**
 * Protocollo CUSTOM DLL (parametro PROTOCOLLO = 5 della stampante).
 *
 * Ricostruito dal comportamento delle librerie Custom CeFdll 1.40 e CeFCom 1.10 (coincidono): la richiesta ha lo
 * stesso frame del protocollo CUSTOM (contatore fisso 00, senza NUL finale), la risposta non ha frame, contatore
 * ne' checksum: `ACK` + N byte di dati (N dipende dal comando) oppure `NAK` + `ERRnn`.
 * SPERIMENTALE: non ancora collaudato su stampante reale.
 */
import { CustomProtocolError } from '../errors.js';
import { type ParsedFrame } from './frame.js';

export const ACK = 0x06;
export const NAK = 0x15;

/**
 * Lunghezze (byte di dati, ACK escluso) delle risposte per comando (prime 4 cifre).
 * Fonti, in ordine di priorita': Command.cfg Custom della lotteria scontrini (21/05/2021), tabella interna
 * di CeFdll 1.40, tabella interna di CeFCom 1.10. Le lunghezze cambiano tra firmware: vanno tarate sulla stampante
 * (vedi `commandTable` e gli avvisi del logger).
 */
export const CUSTOM_DLL_RESPONSE_LENGTHS: Readonly<Record<string, number>> = Object.freeze({
  '1001': 10,
  '1002': 36,
  '1003': 61,
  '1004': 88,
  '1005': 32,
  '1006': 32,
  '1007': 14,
  '1008': 10,
  '1009': 2,
  '1010': 11,
  '1011': 2,
  '1012': 1,
  '1013': 33,
  '1015': 26,
  '1016': 3,
  '1017': 25,
  '1020': 2,
  '1021': 0,
  '1022': 2,
  '1104': 8,
  '1105': 9,
  '1106': 12,
  '1109': 5,
  '1111': 6,
  '1112': 5,
  '1113': 9,
  '1209': 6,
  '1210': 6,
  '1270': 0,
  '1309': 8,
  '1403': 85,
  '1404': 102,
  '1405': 29,
  '1406': 29,
  '1407': 1,
  '1505': 20,
  '1509': 0,
  '1511': 37,
  '1521': 0,
  '2001': 1,
  '2002': 4,
  '2003': 0,
  '2004': 0,
  '2005': 0,
  '2006': 0,
  '2008': 149,
  '2102': 0,
  '2103': 0,
  '2201': 0,
  '2202': 0,
  '2203': 0,
  '2999': 0,
  '3001': 0,
  '3002': 0,
  '3003': 0,
  '3004': 10,
  '3005': 10,
  '3006': 10,
  '3007': 10,
  '3008': 0,
  '3009': 0,
  '3010': 0,
  '3011': 0,
  '3012': 0,
  '3013': 0,
  '3014': 0,
  '3015': 0,
  '3016': 0,
  '3017': 0,
  '3019': 0,
  '3020': 0,
  '3021': 0,
  '3022': 0,
  '3101': 0,
  '3116': 0,
  '3301': 0,
  '3401': 0,
  '3404': 14,
  '3405': 14,
  '3407': 14,
  '3501': 0,
  '3900': 0,
  '4001': 0,
  '4002': 0,
  '4003': 0,
  '4004': 0,
  '4005': 0,
  '4006': 0,
  '4007': 0,
  '5001': 0,
  '5002': 0,
  '5003': 0,
  '5004': 0,
  '5005': 0,
  '5006': 0,
  '5007': 0,
  '5008': 0,
  '6301': 0,
  '6302': 0,
  '6403': 0,
  '6414': 16,
  '6415': 16,
  '6601': 0,
  '6602': 0,
  '6603': 0,
  '6612': 0,
  '6613': 0,
  '6614': 0,
  '6615': 0,
  '6616': 0,
  '6801': 1,
  '7001': 0,
  '7005': 0,
  '7006': 0,
  '7007': 0,
  '7008': 0,
  '7009': 0,
  '7101': 1,
  '7102': 0,
  '7103': 0,
  '7104': 5,
  '7106': 0,
  '7107': 1,
  '7108': 1,
  '7400': 2,
  '7401': 2,
  '7402': 12,
  '7403': 123,
  '7404': 3,
  '7405': 12,
  '7406': 2,
  '8001': 0,
  '8002': 0,
  '8003': 0,
  '8004': 34,
  '8005': 0,
  '8006': 36,
  '8007': 0,
  '8008': 12,
  '9000': 50,
  '9001': 0,
  '9002': 50,
  '9007': 32,
  '9100': 0,
  '9101': 0,
  '9102': 0,
  '9999': 0,
});

/**
 * Legge un file `Command.cfg` Custom: righe `comando<TAB o spazi>byte<...>timeout<...>attesa`.
 * Ignora righe vuote, commenti `//` e righe malformate (senza lanciare errori).
 */
export function parseCommandCfg(text: string): Record<string, number> {
  const result: Record<string, number> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    const [key, value] = trimmed.split(/\s+/);
    if (key === undefined || value === undefined) continue; // meno di 2 campi
    if (!/^\d{4}$/.test(key) || !/^\d+$/.test(value)) continue;
    result[key] = parseInt(value, 10);
  }
  return result;
}

/** Unisce la tabella interna con l'eventuale `commandTable` (che ha precedenza). */
export function buildResponseTable(commandTable?: string | Record<string, number>): Record<string, number> {
  const override = typeof commandTable === 'string' ? parseCommandCfg(commandTable) : commandTable ?? {};
  const table: Record<string, number> = { ...CUSTOM_DLL_RESPONSE_LENGTHS };
  for (const [key, len] of Object.entries(override)) {
    if (/^\d{4}$/.test(key) && Number.isInteger(len) && len >= 0) table[key] = len;
  }
  return table;
}

/** Chiave di ricerca nella tabella: prime 4 cifre del comando. */
export function commandKey(command: string): string {
  return command.substring(0, 4);
}

/** Comandi i cui dati sono usati dalla libreria e impatto di una risposta vuota. */
export const DLL_DATA_DEPENDENCIES: Readonly<Record<string, string>> = Object.freeze({
  '1014': 'modello stampante non rilevato: si usano i valori di default',
  '1511': 'stato RT non disponibile, l\'RT risulta fuori servizio',
  '7101': 'verifica di reso/annullo non disponibile',
  '1517': 'stato del documento non disponibile',
  '1520': 'dati diagnostici non disponibili',
  '1018': 'dati diagnostici non disponibili',
  '1115': 'dati diagnostici non disponibili',
  '1510': 'dati diagnostici non disponibili',
  '7012': 'dati IVA/diagnostici non disponibili',
  '8008': 'dati della risposta non disponibili'
});

/**
 * Converte la risposta grezza CUSTOM DLL (ACK + dati, oppure NAK + ERRnn) in un ParsedFrame.
 * Contatore e checksum non esistono in questo protocollo: restano `undefined`.
 */
export function parseDllResponse(raw: Buffer): ParsedFrame {
  if (raw.length === 0) throw new CustomProtocolError('Risposta CUSTOM DLL vuota', raw);
  const rawString = raw.toString('latin1');
  const first = raw[0];
  const rest = raw.subarray(1).toString('latin1');
  if (first === ACK) {
    return { complete: true, counter: undefined, checksumValid: undefined, isError: false, data: rest, rawString };
  }
  if (first === NAK) {
    const m = /^ERR(\d{2})/.exec(rest);
    if (!m) throw new CustomProtocolError(`Risposta NAK CUSTOM DLL non nel formato ERRnn: ${raw.toString('hex')}`, raw);
    return {
      complete: true,
      counter: undefined,
      checksumValid: undefined,
      isError: true,
      errorCode: parseInt(m[1] ?? '', 10), // il gruppo (\d{2}) e' obbligatorio: '' non si verifica mai
      data: rest,
      rawString
    };
  }
  throw new CustomProtocolError(`Risposta CUSTOM DLL con primo byte inatteso: ${raw.toString('hex')}`, raw);
}
