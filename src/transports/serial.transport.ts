import { type ITransport, type ReadRequest } from './transport.interface.js';
import { CustomConnectionError, CustomTimeoutError } from '../errors.js';
import { FrameReader } from './frame-buffer.js';

/**
 * Sottoinsieme dell'API di `serialport` realmente usato. `serialport` e' una peer dependency
 * opzionale (installata solo in sviluppo per i test): i tipi sono dichiarati localmente perche' la
 * build della libreria non deve dipendere dalla sua presenza.
 */
interface SerialPortLike {
  isOpen: boolean;
  open(cb: (err: Error | null) => void): void;
  write(data: Buffer, cb: (err: Error | null | undefined) => void): void;
  drain(cb: (err: Error | null | undefined) => void): void;
  close(cb: () => void): void;
  on(event: 'data', listener: (chunk: Buffer) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  on(event: 'close', listener: () => void): void;
}

type SerialPortConstructor = new (options: {
  path: string;
  baudRate: number;
  dataBits: 7 | 8;
  parity: 'none' | 'odd' | 'even';
  stopBits: 1 | 2;
  autoOpen: boolean;
  /** Binding alternativo di serialport (solo test); assente = autodetect del binding nativo. */
  binding?: unknown;
}) => SerialPortLike;

interface SerialPortModule {
  SerialPort?: SerialPortConstructor;
  default?: { SerialPort?: SerialPortConstructor };
}

export class SerialTransport implements ITransport {
  private port: SerialPortLike | null = null;
  private reader = new FrameReader();
  private connected = false;

  constructor(
    private readonly path: string,
    private readonly baudRate = 19200,
    private readonly dataBits: 7 | 8 = 8,
    private readonly parity: 'none' | 'odd' | 'even' = 'none',
    private readonly stopBits: 1 | 2 = 1,
    private readonly defaultTimeoutMs = 8000,
    /**
     * Binding di serialport da usare al posto di quello nativo (es. `MockBinding` di `@serialport/binding-mock`).
     * Punto di iniezione per i test automatici senza hardware: e' un parametro finale opzionale del costruttore e
     * non fa parte di `ConnectionOptions`, quindi l'API pubblica d'uso (`{ type: 'serial', ... }`) non cambia.
     */
    private readonly binding?: unknown
  ) {}

  async connect(): Promise<void> {
    let SerialPortClass: SerialPortConstructor | undefined;
    try {
      // Caricamento dinamico di serialport
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment -- serialport e' una peer dependency opzionale: senza @ts-ignore la build fallirebbe dove non e' installata (con @ts-expect-error fallirebbe dove lo e')
      // @ts-ignore
      const serialPortModule = (await import('serialport')) as unknown as SerialPortModule;
      SerialPortClass = serialPortModule.SerialPort ?? serialPortModule.default?.SerialPort;
    } catch {
      throw new Error(
        'Il modulo "serialport" non è installato. Per comunicare tramite porta seriale/USB, installalo con: npm install serialport'
      );
    }

    if (!SerialPortClass) {
      throw new Error('Il modulo "serialport" non esporta SerialPort');
    }
    const PortClass = SerialPortClass;

    return new Promise((resolve, reject) => {
      const reader = new FrameReader();
      this.reader = reader;

      const port = new PortClass({
        path: this.path,
        baudRate: this.baudRate,
        dataBits: this.dataBits,
        parity: this.parity,
        stopBits: this.stopBits,
        autoOpen: false,
        ...(this.binding !== undefined ? { binding: this.binding } : {})
      });
      this.port = port;
      // Gli eventi di una porta ormai sostituita non devono toccare lo stato di quella corrente.
      const isCurrent = () => this.port === port;

      port.open((err: Error | null) => {
        if (err) {
          reject(err);
          return;
        }
        this.connected = true;
        resolve();
      });

      port.on('data', (chunk: Buffer) => {
        reader.feed(chunk);
      });

      port.on('error', (err: Error) => {
        if (isCurrent()) this.connected = false;
        // L'errore non viene ingoiato: rifiuta le letture pendenti (e la connect se ancora in corso)
        reader.failAll(err);
        reject(err);
      });

      port.on('close', () => {
        if (isCurrent()) this.connected = false;
        reader.failAll(new CustomConnectionError('Porta seriale chiusa'));
      });
    });
  }

  async write(data: Buffer): Promise<void> {
    const port = this.port;
    if (!this.connected || !port) {
      throw new CustomConnectionError('Porta seriale non aperta');
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new CustomTimeoutError('Timeout scrittura dati seriali verso la stampante', this.defaultTimeoutMs));
      }, this.defaultTimeoutMs);
      const done = (err?: Error | null) => {
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      port.write(data, (err) => {
        if (err) done(err);
        else port.drain((drainErr) => { done(drainErr); });
      });
    });
  }

  async read(timeoutMs: number = this.defaultTimeoutMs, request?: ReadRequest): Promise<Buffer> {
    if (!this.connected || !this.port) {
      throw new CustomConnectionError('Porta seriale non aperta');
    }

    return this.reader.read(
      timeoutMs,
      () => new CustomTimeoutError('Timeout lettura dati seriali dalla stampante', timeoutMs),
      request
    );
  }

  /** Scarta i byte ricevuti e non ancora consumati. */
  flush(): void {
    this.reader.flush();
  }

  async close(): Promise<void> {
    this.reader.failAll(new CustomConnectionError('Trasporto seriale chiuso'));
    const port = this.port;
    this.port = null;
    this.connected = false;
    if (port?.isOpen) {
      await new Promise<void>((resolve) => {
        port.close(() => { resolve(); });
      });
    }
    this.reader.flush();
  }

  isConnected(): boolean {
    return this.connected;
  }
}
