/**
 * Interfaccia per il trasporto di comunicazione con la stampante
 */

/**
 * Tipo di lettura richiesta al trasporto.
 * - `frame` (default): frame STX..ETX del protocollo CUSTOM;
 * - `dll`: risposta CUSTOM DLL (ACK + `dataLength` byte, oppure NAK + `ERRnn`); `dataLength` assente = non nota
 *   (lettura fino a una pausa di `idleMs`).
 */
export type ReadRequest = { kind: 'frame' } | { kind: 'dll'; dataLength?: number; idleMs: number; strictLength?: boolean };

export interface ITransport {
  connect(): Promise<void>;
  write(data: Buffer): Promise<void>;
  read(timeoutMs: number, request?: ReadRequest): Promise<Buffer>;
  /** Scarta i byte ricevuti e non ancora consumati (risposte tardive). Opzionale per trasporti personalizzati. */
  flush?(): void;
  close(): Promise<void>;
  isConnected(): boolean;
}
