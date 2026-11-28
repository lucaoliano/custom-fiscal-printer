import { type ITransport, type ReadRequest } from './transport.interface.js';
import { buildFrame, parseRequest } from '../protocol/frame.js';
import { CustomTimeoutError } from '../errors.js';

/** `raw` (solo modalita' `custom-dll`): byte grezzi della risposta, per testare i casi limite. */
export type MockHandler = (command: string, counter: number) => { error?: number; data?: string; raw?: Buffer };

export interface MockTransportOptions {
  /** `'custom-dll'`: le risposte sono `ACK + dati` / `NAK + ERRnn` invece dei frame CUSTOM. */
  protocol?: 'custom' | 'custom-dll';
}

export class MockTransport implements ITransport {
  private connected = false;
  private responseQueue: Buffer[] = [];
  public sentFrames: Buffer[] = [];
  public sentCommands: string[] = [];
  private customHandler: MockHandler | null = null;
  /** Contatore dell'ultima richiesta ricevuta: le risposte lo riecheggiano. */
  private lastCounter = 1;

  private readonly dll: boolean;

  constructor(handler?: MockHandler, options: MockTransportOptions = {}) {
    this.dll = options.protocol === 'custom-dll';
    if (handler) {
      this.customHandler = handler;
    }
  }

  setHandler(handler: MockHandler) {
    this.customHandler = handler;
  }

  queueResponse(rawBuffer: Buffer) {
    this.responseQueue.push(rawBuffer);
  }

  queueCommandResponse(command: string, counter: number, data = '', errorCode?: number) {
    if (this.dll) {
      this.responseQueue.push(
        errorCode
          ? Buffer.from([0x15, ...Buffer.from(`ERR${errorCode.toString().padStart(2, '0')}`, 'latin1')])
          : Buffer.concat([Buffer.from([0x06]), Buffer.from(data, 'latin1')])
      );
      return;
    }
    const payload = errorCode ? `ERR${errorCode.toString().padStart(2, '0')}` : `0000${data}`;
    const frame = buildFrame(payload, counter);
    this.responseQueue.push(frame);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- l'interfaccia ITransport e' asincrona; il mock e' sincrono
  async connect(): Promise<void> {
    this.connected = true;
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- l'interfaccia ITransport e' asincrona; il mock e' sincrono
  async write(data: Buffer): Promise<void> {
    if (!this.connected) {
      throw new Error('Mock transport non connesso');
    }

    this.sentFrames.push(data);
    const parsed = parseRequest(data);
    const cmd = parsed.command || '';
    this.lastCounter = parsed.counter;
    this.sentCommands.push(cmd);

    // Se c'è un handler personalizzato, genera risposta automatica
    if (this.customHandler) {
      const res = this.customHandler(cmd, parsed.counter);
      if (this.dll && res.raw) this.responseQueue.push(res.raw);
      else this.queueCommandResponse(cmd, parsed.counter, res.data ?? '', res.error);
    } else if (this.responseQueue.length === 0) {
      // Risposta generica positiva: 4 byte di stato '0000' + data vuota
      this.queueCommandResponse(cmd, parsed.counter, '');
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- firma di ITransport: il mock e' sincrono
  async read(timeoutMs = 1000, request?: ReadRequest): Promise<Buffer> {
    if (!this.connected) {
      throw new Error('Mock transport non connesso');
    }

    const next = this.responseQueue.shift();
    if (next !== undefined) {
      // come la lettura reale: oltre ACK + dataLength byte non si consuma altro
      if (request?.kind === 'dll' && request.dataLength !== undefined && next[0] === 0x06) {
        if (request.strictLength === true && next.length < 1 + request.dataLength) {
          throw new CustomTimeoutError(
            `Timeout lettura CUSTOM DLL (strictLength): attesi ${request.dataLength} byte di dati, ricevuti ${next.length - 1}: ${next.toString('hex')}`,
            timeoutMs
          );
        }
        return next.subarray(0, 1 + request.dataLength);
      }
      return next;
    }
    if (this.dll) return Buffer.from([0x06]);

    // Se vuota, genera risposta positiva che riecheggia il contatore dell'ultima richiesta
    return buildFrame('0000', this.lastCounter);
  }

  /** Il mock non bufferizza byte di rete: le risposte accodate dai test restano disponibili. */
  flush(): void {
    // intenzionalmente vuoto: nessun buffer di rete da svuotare
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- l'interfaccia ITransport e' asincrona; il mock e' sincrono
  async close(): Promise<void> {
    this.connected = false;
    this.responseQueue = [];
    this.sentFrames = [];
    this.sentCommands = [];
  }

  isConnected(): boolean {
    return this.connected;
  }
}
