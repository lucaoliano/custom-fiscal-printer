// @serialport/binding-mock non espone i tipi tramite "exports" (risoluzione ESM/NodeNext): dichiarazione minima di quanto usato nei test.
declare module '@serialport/binding-mock' {
  export interface MockPortBinding {
    recording: Buffer;
    emitData(data: Buffer | string): void;
  }
  export const MockBinding: {
    reset(): void;
    createPort(path: string, opt?: { echo?: boolean; record?: boolean }): void;
    list(): Promise<unknown[]>;
    open(options: { path: string; baudRate: number }): Promise<MockPortBinding>;
  };
}
