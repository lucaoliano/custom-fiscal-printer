#!/usr/bin/env node
import * as readline from 'readline';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EmulatedPrinter, type Fault } from './emulator.js';
import { startEmulatorServer } from './server.js';

const USAGE = `Emulatore di registratore telematico Custom (per sviluppo, non è una stampante vera)

Uso: custom-fiscal-emulator [opzioni]

  --host <indirizzo>     default 127.0.0.1 (l'emulatore non ha autenticazione)
  --port <porta>         default 9100
  --model rx|legacy      identificazione della stampante (default rx)
  --protocol custom|custom-dll
                         protocollo emulato (default custom; custom-dll = risposte ACK/NAK senza frame)
  --serial <matricola>   matricola dell'RT, 11 caratteri
  --last-z <numero>      ultimo azzeramento Z già fatto (default 0)
  --paper-out            parte con la carta esaurita
  --cover-open           parte con il coperchio aperto
  --fault <prefisso>:<guasto>[:<arg>][*<volte>]
                         guasti: error:<codice> | lose-command | lose-reply | truncate-reply | silence | delay:<ms>
                                 | split-reply:<ms> | dll-length:<±byte> (solo custom-dll)
                         esempio: --fault 3011:lose-reply   --fault 3004:error:16*3
  --verbose              stampa ogni comando ricevuto

Comandi da tastiera mentre gira: paper-out, paper-ok, cover-open, cover-close, state, fault <come sopra>, quit.`;

export function parseFault(spec: string): { prefix: string; fault: Fault; times: number } {
  const [body = '', count] = spec.split('*');
  const [prefix, kind, arg] = body.split(':');
  const times = count === undefined ? 1 : parseInt(count, 10);
  if (!prefix || !kind || !Number.isInteger(times) || times < 1) throw new Error(`Guasto non valido: ${spec}`);
  const number = (what: string) => {
    const n = Number(arg);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${what} non valido in: ${spec}`);
    return n;
  };
  switch (kind) {
    case 'error':
      return { prefix, fault: { kind, code: number('Codice') }, times };
    case 'delay':
      return { prefix, fault: { kind, ms: number('Ritardo') }, times };
    case 'split-reply':
      return { prefix, fault: { kind, ms: number('Pausa') }, times };
    case 'dll-length': {
      const delta = Number(arg);
      if (arg === undefined || !Number.isInteger(delta)) throw new Error(`Differenza di byte non valida in: ${spec}`);
      return { prefix, fault: { kind, delta }, times };
    }
    case 'lose-command':
    case 'lose-reply':
    case 'truncate-reply':
    case 'silence':
      return { prefix, fault: { kind }, times };
    default:
      throw new Error(`Guasto sconosciuto: ${kind}`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const value = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    if (i === -1) return undefined;
    const v = args[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} richiede un valore`);
    return v;
  };
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const model = value('--model');
  if (model !== undefined && model !== 'rx' && model !== 'legacy') throw new Error('--model: rx oppure legacy');
  const protocol = value('--protocol');
  if (protocol !== undefined && protocol !== 'custom' && protocol !== 'custom-dll') throw new Error('--protocol: custom oppure custom-dll');
  const lastZ = value('--last-z');
  const printer = new EmulatedPrinter({
    model,
    protocol,
    serial: value('--serial'),
    lastZ: lastZ === undefined ? undefined : parseInt(lastZ, 10)
  });
  if (args.includes('--paper-out')) printer.setPaper({ empty: true });
  if (args.includes('--cover-open')) printer.setCoverOpen(true);
  args.forEach((a, i) => {
    if (a !== '--fault') return;
    const spec = args[i + 1];
    if (!spec) throw new Error('--fault richiede un valore');
    const { prefix, fault, times } = parseFault(spec);
    printer.inject(prefix, fault, times);
  });

  const verbose = args.includes('--verbose');
  const port = Number(value('--port') ?? 9100);
  const server = await startEmulatorServer(printer, {
    host: value('--host'),
    port,
    onCommand: verbose ? (c) => { console.log(`RX ${c}`); } : undefined
  });
  console.log(`Emulatore in ascolto su ${server.host}:${server.port} (modello ${model ?? 'rx'}, protocollo ${protocol ?? 'custom'})`);

  const stop = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => { void stop(); });
  process.on('SIGTERM', () => { void stop(); });

  if (process.stdin.isTTY) {
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const [cmd, ...rest] = line.trim().split(/\s+/);
      try {
        switch (cmd) {
          case 'paper-out':
            { printer.setPaper({ empty: true }); return; }
          case 'paper-ok':
            { printer.setPaper({ empty: false, nearEnd: false }); return; }
          case 'cover-open':
            { printer.setCoverOpen(true); return; }
          case 'cover-close':
            { printer.setCoverOpen(false); return; }
          case 'state':
            { console.log(printer.snapshot()); return; }
          case 'fault': {
            const { prefix, fault, times } = parseFault(rest.join(' '));
            printer.inject(prefix, fault, times); return;
          }
          case 'quit':
            return void stop();
          case '':
            return;
          default:
            console.log(`Comando sconosciuto: ${cmd}`);
        }
      } catch (e) {
        console.log((e as Error).message);
      }
    });
  }
}

/** true se il modulo è lanciato direttamente (anche tramite il symlink `bin` di npm), non importato. */
function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((e: unknown) => {
    console.error((e as Error).message);
    process.exit(1);
  });
}
