import { CustomConnectionError, CustomTimeoutError } from '../errors.js';
import { ACK, CUSTOM_DLL_RESPONSE_LENGTHS, commandKey, NAK } from '../protocol/custom-dll.js';
import { buildFrame, parseRequest } from '../protocol/frame.js';
import { type ITransport, type ReadRequest } from '../transports/transport.interface.js';
import { EmulatedPrinter, type EmulatorReply } from './emulator.js';

/**
 * Frame di risposta CUSTOM per un `EmulatorReply`: ERRnn oppure eco dei primi 4 caratteri del comando + dati.
 * L'eco è verificato sul traffico del driver Java (`1013` -> `1013BIG 3...`, `71020` -> `7102`); senza `command`
 * (retrocompatibilità) l'eco è `0000`.
 */
export function replyFrame(reply: EmulatorReply, counter: number, command?: string): Buffer {
  const echo = command === undefined ? '0000' : commandKey(command).padEnd(4, '0');
  const payload = reply.error !== undefined ? `ERR${String(reply.error).padStart(2, '0')}` : `${echo}${reply.data ?? ''}`;
  return buildFrame(payload, counter);
}

/**
 * Risposta CUSTOM DLL: `NAK + ERRnn` oppure `ACK + dati`. I dati sono quelli della risposta CUSTOM, portati alla
 * lunghezza di `CUSTOM_DLL_RESPONSE_LENGTHS` (spazi a destra o troncamento); se il comando non è in tabella restano
 * così come sono. `dllLengthDelta` (guasto `dll-length`) somma n byte alla lunghezza di destinazione.
 */
export function dllReplyBytes(reply: EmulatorReply, command: string): Buffer {
  if (reply.error !== undefined) {
    return Buffer.concat([Buffer.from([NAK]), Buffer.from(`ERR${String(reply.error).padStart(2, '0')}`, 'latin1')]);
  }
  const data = reply.data ?? '';
  const base = CUSTOM_DLL_RESPONSE_LENGTHS[commandKey(command)] ?? data.length;
  const target = Math.max(0, base + (reply.dllLengthDelta ?? 0));
  return Buffer.concat([Buffer.from([ACK]), Buffer.from(data.padEnd(target, ' ').substring(0, target), 'latin1')]);
}

/** Byte di risposta nel protocollo emulato dalla stampante. */
export function replyBytes(protocol: 'custom' | 'custom-dll', reply: EmulatorReply, request: { counter: number; command: string }): Buffer {
  return protocol === 'custom-dll' ? dllReplyBytes(reply, request.command) : replyFrame(reply, request.counter, request.command);
}

export interface EmulatorTransportOptions {
  /**
   * false (default): silenzi e ritardi oltre il timeout del client lo fanno scadere subito, senza attendere davvero.
   * true: attende i tempi reali.
   */
  realTime?: boolean;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Trasporto in processo verso un `EmulatedPrinter`: nessun socket, utile nei test unitari di chi usa la libreria.
 * Rispetta i guasti iniettati (connessione che cade, risposta troncata, silenzio, ritardo).
 */
export class EmulatorTransport implements ITransport {
  private open = false;
  private inbox: Buffer[] = [];
  private peerClosed = false;
  private delayed: { ms: number; frame: Buffer } | null = null;
  private silent = false;
  /** Comandi ricevuti da questa connessione. */
  readonly sentCommands: string[] = [];

  constructor(
    readonly printer: EmulatedPrinter,
    private readonly options: EmulatorTransportOptions = {}
  ) {}

  // eslint-disable-next-line @typescript-eslint/require-await -- ITransport è asincrona; l'emulatore risponde in modo sincrono
  async connect(): Promise<void> {
    this.open = true;
    this.peerClosed = false;
    this.inbox = [];
    this.delayed = null;
    this.silent = false;
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- ITransport è asincrona; l'emulatore risponde in modo sincrono
  async write(data: Buffer): Promise<void> {
    if (!this.open) throw new CustomConnectionError('Trasporto dell’emulatore non connesso');
    const request = parseRequest(data);
    this.sentCommands.push(request.command);
    const reply = this.printer.handle(request.command);
    const frame = replyBytes(this.printer.protocol, reply, request);
    const delivery = reply.delivery ?? 'normal';
    if (delivery === 'normal') this.inbox.push(frame);
    else if (delivery === 'close') this.peerClosed = true;
    else if (delivery === 'truncate') {
      this.inbox.push(frame.subarray(0, Math.ceil(frame.length / 2)));
      this.peerClosed = true;
    } else if (delivery === 'silence') this.silent = true;
    else this.delayed = { ms: delivery.delayMs, frame };
  }

  async read(timeoutMs: number, request?: ReadRequest): Promise<Buffer> {
    if (!this.open) throw new CustomConnectionError('Trasporto dell’emulatore non connesso');
    const timeout = async (): Promise<never> => {
      if (this.options.realTime) await sleep(timeoutMs);
      throw new CustomTimeoutError('Timeout lettura dall’emulatore', timeoutMs);
    };
    const next = this.inbox.shift();
    if (next) return this.shape(next, timeoutMs, request);
    if (this.delayed) {
      const { ms, frame } = this.delayed;
      if (ms > timeoutMs) return timeout();
      this.delayed = null;
      if (this.options.realTime) await sleep(ms);
      return this.shape(frame, timeoutMs, request);
    }
    if (this.peerClosed) {
      this.open = false;
      throw new CustomConnectionError('Connessione chiusa dalla stampante');
    }
    // `silent`: nessuna risposta arriverà mai, si attende solo il timeout
    return timeout();
  }

  /**
   * Come la lettura di rete in CUSTOM DLL: oltre ACK + `dataLength` byte non si consuma altro; con `strictLength` e
   * meno byte la lettura scade. La pausa di `split-reply` non ha effetto: in processo la risposta arriva intera.
   */
  private shape(bytes: Buffer, timeoutMs: number, request?: ReadRequest): Buffer {
    if (request?.kind !== 'dll' || request.dataLength === undefined || bytes[0] !== ACK) return bytes;
    if (request.strictLength === true && bytes.length < 1 + request.dataLength) {
      throw new CustomTimeoutError(
        `Timeout lettura CUSTOM DLL (strictLength): attesi ${request.dataLength} byte di dati, ricevuti ${bytes.length - 1}`,
        timeoutMs
      );
    }
    return bytes.subarray(0, 1 + request.dataLength);
  }

  /** Scarta anche la risposta in ritardo, come lo scarto dei byte residui sul socket. */
  flush(): void {
    this.inbox = [];
    this.delayed = null;
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- ITransport è asincrona; l'emulatore risponde in modo sincrono
  async close(): Promise<void> {
    this.open = false;
    this.inbox = [];
  }

  isConnected(): boolean {
    return this.open;
  }
}
