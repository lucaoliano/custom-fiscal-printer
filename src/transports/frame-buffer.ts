import { CustomProtocolError, CustomTimeoutError } from '../errors.js';
import { type ReadRequest } from './transport.interface.js';

/** Dimensione massima dell'accumulatore di ricezione (64 KiB). */
export const MAX_FRAME_BUFFER = 64 * 1024;

/**
 * Estrae il primo frame completo STX..ETX dal buffer.
 * - i byte prima dell'STX vengono scartati;
 * - l'ETX viene cercato DOPO l'STX.
 * Restituisce il frame (se completo) e il buffer residuo.
 */
export function extractFrame(buffer: Buffer): { frame: Buffer | null; rest: Buffer } {
  const stx = buffer.indexOf(0x02);
  if (stx === -1) {
    // Nessun STX: tutto il contenuto è rumore
    return { frame: null, rest: Buffer.alloc(0) };
  }
  const etx = buffer.indexOf(0x03, stx);
  if (etx === -1) {
    return { frame: null, rest: buffer.subarray(stx) };
  }
  return { frame: buffer.subarray(stx, etx + 1), rest: buffer.subarray(etx + 1) };
}

/** Pausa (ms) dopo cui, con ACK seguito da byte non incorniciati, si conclude che il protocollo e' sbagliato. */
const MISMATCH_IDLE_MS = 500;

const ACK = 0x06;
const NAK = 0x15;
const STX = 0x02;

/**
 * Accumulatore di byte grezzi con estrazione frame e limite di dimensione.
 * I byte prima dell'STX vengono scartati all'estrazione (`take`), non alla ricezione.
 */
export class FrameBuffer {
  private buf: Buffer = Buffer.alloc(0);

  constructor(private readonly maxSize: number = MAX_FRAME_BUFFER) {}

  /**
   * Aggiunge dati. Se il limite viene superato svuota il buffer e lancia CustomProtocolError.
   */
  push(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    if (this.buf.length > this.maxSize) {
      const size = this.buf.length;
      this.buf = Buffer.alloc(0);
      throw new CustomProtocolError(`Buffer di ricezione oltre il limite (${size} > ${this.maxSize} byte)`);
    }
  }

  /** Estrae il prossimo frame completo, o null (scartando il rumore prima dell'STX). */
  take(): Buffer | null {
    const { frame, rest } = extractFrame(this.buf);
    this.buf = rest;
    return frame;
  }

  /** Byte grezzi bufferizzati (senza consumarli). */
  peek(): Buffer {
    return this.buf;
  }

  /** Consuma e restituisce i primi `n` byte. */
  consume(n: number): Buffer {
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  clear(): void {
    this.buf = Buffer.alloc(0);
  }

  get length(): number {
    return this.buf.length;
  }
}

interface ReadControl {
  resolve(b: Buffer): void;
  reject(e: Error): void;
  /** Imposta (sostituendolo) il timer di pausa. */
  setIdle(ms: number, fn: () => void): void;
  clearIdle(): void;
}

interface ReadHandlers {
  /** Chiamato ad ogni dato ricevuto (e all'avvio). */
  check(ctl: ReadControl): void;
  /** Chiamato alla scadenza del timeout. */
  timeout(ctl: ReadControl): void;
}

/**
 * Lettura con timeout su un FrameBuffer: gestione condivisa da trasporti TCP e seriale.
 * Le letture pendenti vengono rifiutate subito su chiusura/errore (failAll) e hanno i timer ripuliti.
 * Supporta la lettura di frame STX..ETX (CUSTOM) e delle risposte ACK/NAK senza frame (CUSTOM DLL).
 */
export class FrameReader {
  private readonly frames = new FrameBuffer();
  private pending: { check: () => void; fail: (e: Error) => void }[] = [];
  /** Errore (overflow) arrivato senza letture pendenti: viene restituito alla prossima `read`. */
  private deferredError: Error | null = null;

  /** Da chiamare ad ogni chunk ricevuto. Errori di overflow rifiutano le letture pendenti. */
  feed(chunk: Buffer): void {
    try {
      this.frames.push(chunk);
    } catch (e) {
      if (this.pending.length === 0) this.deferredError = e as Error;
      this.failAll(e as Error);
      return;
    }
    for (const p of [...this.pending]) p.check();
  }

  /** Scarta i byte bufferizzati. */
  flush(): void {
    this.frames.clear();
    this.deferredError = null;
  }

  /** Rifiuta immediatamente tutte le letture pendenti. */
  failAll(err: Error): void {
    const list = this.pending;
    this.pending = [];
    for (const p of list) p.fail(err);
  }

  read(timeoutMs: number, makeTimeoutError: () => Error, request?: ReadRequest): Promise<Buffer> {
    if (this.deferredError) {
      const err = this.deferredError;
      this.deferredError = null;
      return Promise.reject(err);
    }
    if (request?.kind === 'dll') {
      return this.wait(timeoutMs, this.dllHandlers(request, makeTimeoutError, timeoutMs));
    }
    return this.wait(timeoutMs, this.frameHandlers(makeTimeoutError));
  }

  private wait(timeoutMs: number, h: ReadHandlers): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      let idle: NodeJS.Timeout | null = null;
      let done = false;
      const cleanUp = () => {
        done = true;
        if (timer) clearTimeout(timer);
        if (idle) clearTimeout(idle);
        timer = null;
        idle = null;
        const idx = this.pending.indexOf(entry);
        if (idx !== -1) this.pending.splice(idx, 1);
      };
      const ctl: ReadControl = {
        resolve: (b) => {
          if (done) return;
          cleanUp();
          resolve(b);
        },
        reject: (e) => {
          if (done) return;
          cleanUp();
          reject(e);
        },
        setIdle: (ms, fn) => {
          if (idle) clearTimeout(idle);
          idle = setTimeout(() => {
            idle = null;
            if (!done) fn();
          }, ms);
        },
        clearIdle: () => {
          if (idle) clearTimeout(idle);
          idle = null;
        }
      };
      const entry = {
        check: () => {
          if (!done) h.check(ctl);
        },
        fail: (e: Error) => { ctl.reject(e); }
      };
      this.pending.push(entry);
      h.check(ctl);
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- `done` viene modificato da check() (resolve/reject): TS non vede la mutazione
      if (done) return;
      timer = setTimeout(() => {
        timer = null;
        if (!done) h.timeout(ctl);
      }, timeoutMs);
    });
  }

  /** Lettura di un frame STX..ETX, con rilevamento di un protocollo diverso da CUSTOM. */
  private frameHandlers(makeTimeoutError: () => Error): ReadHandlers {
    let sawAny = false;
    let firstAck = false;
    let noiseBytes = 0;
    let sample: Buffer = Buffer.alloc(0);
    const mismatch = () =>
      new CustomProtocolError(
        "BAD PRINTER PROTOCOL, SET CUSTOM: la stampante non risponde con frame STX/ETX. Se è impostata su CUSTOM DLL usa protocol: 'custom-dll'",
        sample,
        'custom-dll'
      );
    return {
      check: (ctl) => {
        const buf = this.frames.peek();
        if (buf.length > 0) {
          let skip = 0;
          if (!sawAny) {
            sawAny = true;
            if (buf[0] === ACK) {
              firstAck = true;
              skip = 1;
            }
          }
          const stx = buf.indexOf(STX);
          const end = stx === -1 ? buf.length : stx;
          if (end > skip) {
            noiseBytes += end - skip;
            if (sample.length < 64) sample = Buffer.concat([sample, buf.subarray(skip, end)]).subarray(0, 64);
          }
        }
        const frame = this.frames.take();
        if (frame) {
          ctl.resolve(frame);
        } else if (firstAck && noiseBytes > 0 && this.frames.length === 0) {
          ctl.setIdle(MISMATCH_IDLE_MS, () => { ctl.reject(mismatch()); });
        } else {
          ctl.clearIdle();
        }
      },
      timeout: (ctl) => { ctl.reject(noiseBytes > 0 ? mismatch() : makeTimeoutError()); }
    };
  }

  /** Lettura di una risposta CUSTOM DLL: ACK + dati, oppure NAK + ERRnn. */
  private dllHandlers(
    req: { dataLength?: number; idleMs: number; strictLength?: boolean },
    makeTimeoutError: () => Error,
    timeoutMs: number
  ): ReadHandlers {
    // strict: solo con lunghezza nota; si attendono tutti gli N byte fino al timeout, senza chiusura per pausa
    const strict = req.strictLength === true && req.dataLength !== undefined;
    const finish = (ctl: ReadControl, n?: number) => { ctl.resolve(Buffer.from(this.frames.consume(n ?? this.frames.length))); };
    return {
      check: (ctl) => {
        const buf = this.frames.peek();
        const first = buf[0];
        if (first === undefined) return; // buffer vuoto
        if (first === STX) {
          const raw = Buffer.from(buf);
          this.frames.clear();
          ctl.reject(
            new CustomProtocolError(
              "La stampante risponde con il protocollo CUSTOM: imposta protocol: 'custom'",
              raw,
              'custom'
            )
          );
        } else if (first === ACK) {
          const have = buf.length - 1;
          if (req.dataLength === 0) { finish(ctl, 1); return; }
          if (req.dataLength !== undefined && have >= req.dataLength) { finish(ctl, 1 + req.dataLength); return; }
          if (strict) return;
          // lunghezza non nota: pausa anche senza dati; nota ma incompleta: pausa solo dopo almeno 1 byte di dati
          if (req.dataLength === undefined || have >= 1) ctl.setIdle(req.idleMs, () => { finish(ctl); });
        } else if (first === NAK) {
          if (buf.length >= 6) { finish(ctl, 6); return; }
          ctl.setIdle(req.idleMs, () => { finish(ctl); });
        } else {
          const raw = Buffer.from(buf);
          this.frames.clear();
          ctl.reject(
            new CustomProtocolError(
              `Risposta CUSTOM DLL con primo byte inatteso (0x${first.toString(16).padStart(2, '0')}): ${raw.toString('hex')}`,
              raw
            )
          );
        }
      },
      timeout: (ctl) => {
        const buf = this.frames.peek();
        if (strict && req.dataLength !== undefined && buf.length > 0 && buf[0] === ACK && buf.length < 1 + req.dataLength) {
          const raw = Buffer.from(buf);
          this.frames.clear();
          ctl.reject(
            new CustomTimeoutError(
              `Timeout lettura CUSTOM DLL (strictLength): attesi ${req.dataLength} byte di dati, ricevuti ${raw.length - 1}: ${raw.toString('hex')}`,
              timeoutMs
            )
          );
        } else if (this.frames.length > 0) finish(ctl);
        else ctl.reject(makeTimeoutError());
      }
    };
  }
}
