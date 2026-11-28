# custom-fiscal-printer

**English** · [Italiano](README.it.md)

A **Node.js / TypeScript** driver for **Custom** fiscal printers and Italian telematic cash registers (*Registratori Telematici*, RT): Kube II F, Q3X F, Big Plus, Fusion and compatible models.

The module speaks Custom's packet protocol (STX/ETX) directly over TCP or serial, with no JDK, JavaPOS or native libraries. The protocol was reconstructed by analysing the `CUSTOMJPOSF` 3.00.02 JavaPOS driver, whose data-exchange and error-handling logic this module reproduces.

> [!WARNING]
> **Unofficial project, still being validated.** It is not affiliated with or endorsed by Custom S.p.A. Product names are trademarks of their respective owners. Behaviour is covered by automated tests and has been compared against the official driver's bytecode, but **it has not yet been tested on a real printer**: validate it on your own model and firmware before using it in production. The software is provided without warranty (see [LICENSE](LICENSE)).

---

## Features

- **Transports**: TCP (Ethernet / Wi-Fi, port 9100), RS-232 serial / USB Virtual COM via [`serialport`](https://serialport.io), and a *mock* transport for development and testing without hardware.
- **Functional parity with the JavaPOS driver**: command formats, timeouts, sequences and error handling follow the `CUSTOMJPOSF` 3.00.02 bytecode, method by method.
- **Same wire protocol as the JavaPOS driver**: frames are checked against traffic captured from the Java driver on a BIG 3 and an X-KUBE F, and they match byte for byte. No Custom DLL is needed.
- **RT commercial document** (receipt): sales by unit and by weight, item and subtotal discounts and surcharges, item voids, item refunds, not-paid amounts, messages, payments (cash or programmed payment types), lottery code, customer tax code, optional total check.
- **RT simplified invoice**, with customer data printed at payment time as in Java.
- **RT refund and void** linked to a previous document (`7101R` / `7101A`), checked with the printer beforehand.
- **Closures and reports**: Z-report that waits for transmission to the Italian Revenue Agency (*Agenzia delle Entrate*), X-report, periodic reports by date or by Z number, electronic journal (DGFE) printing.
- **Non-fiscal documents** with text styles, alignment, barcodes (including QR, with or without human-readable text) and stored logos; logo upload and deletion.
- **Cash drawer** (open and status) and two-line **customer display**.
- **Diagnostics**: model detection, sensors (paper, cover, journal), fiscal and document state, full RT logical state, document transmission outcome, daily counters, training mode; optional events when cover, paper or journal state changes.
- **Reliability**:
  - commands are serialized, and a transaction prevents other commands from slipping into the middle of a receipt;
  - each response is matched to its command by the packet counter;
  - inputs are validated before sending;
  - errors are typed.

---

## Requirements

- Node.js **22.13** or later.
- The package is **ESM-only** (`"type": "module"`). From CommonJS use `require()` (Node.js >= 22.12, `require(esm)`) or `await import()`.
- For serial / USB: the optional `serialport` package, versions 10 to 13.

## Installation

The package is published on npm:

```bash
npm install @lucaoliano/custom-fiscal-printer
npm install serialport   # only if you use serial or USB
```

Or build from source:

```bash
git clone https://github.com/lucaoliano/custom-fiscal-printer.git
cd custom-fiscal-printer
npm install
npm run build
```

---

## Quick start

The package is ESM-only. From a CommonJS project, load it with `require('@lucaoliano/custom-fiscal-printer')` (Node.js >= 22.12) or `await import('@lucaoliano/custom-fiscal-printer')`.

```typescript
import { CustomFiscalPrinter, CustomFiscalError } from '@lucaoliano/custom-fiscal-printer';

const printer = new CustomFiscalPrinter({ type: 'tcp', host: '192.168.1.50', port: 9100 });

await printer.connect();
try {
  await printer.transaction(async (tx) => {
    await tx.beginFiscalReceipt({ lotteryCode: 'ABCD1234' });

    await tx.printRecItem({ description: 'Caffè', priceInCents: 120, vatRate: 1 });
    await tx.printRecItem({
      description: 'Mele Golden',
      quantity: 1.5,           // 1.5 kg
      unitName: 'Kg',
      unitPriceInCents: 200,   // €2.00/kg (required when quantity ≠ 1)
      priceInCents: 300,
      vatRate: 2
    });

    await tx.printRecItemAdjustment({ type: 'DISCOUNT', description: 'Sconto cassa', amountInCents: 20 });
    await tx.printRecTotal({ amountInCents: 400, description: 'Contanti' });
    await tx.endFiscalReceipt({ trailerLines: ['Grazie e arrivederci'] });
  });
} catch (err) {
  if (err instanceof CustomFiscalError) {
    console.error(`[${err.kind}] ${err.message} (code ${err.code})`);
  }
  throw err;
} finally {
  await printer.disconnect();
}
```

Amounts are always integer **cents**. `vatRate` is the **index** of a VAT rate programmed in the printer (1–9), not the percentage.

> [!NOTE]
> `vatRate` is the index programmed on the printer, which may differ from factory defaults (for example index 1 = 4% and 3 = 22% on some installations): check the printer's programming.

As in the Java driver, each item is sold **either by VAT rate or by department**: `vatRate` sends the rate, while `department` (1–29) sends the department, which applies the rate programmed for it. Passing both throws a `RangeError`.

`connect()` runs the same sequence as opening the device in the Java driver:
- disables buffer mode (`30160`);
- reads the model and RT state (`identify()`, commands `1013`, `1014`, `1511`);
- reads the sensors (`1109`);
- starts periodic status polling.

Some behaviour depends on the model and RT state:
- description length;
- the closing command (`3011`, or `30112` with the payment summary);
- sending `71020`/`71021` when opening a receipt, only when the RT is in service.

Every `beginFiscalReceipt` also checks the fiscal day and document state on the printer (`1010`, `1011`), and returns `{ documentOpen }`.

---

## Connection

> [!IMPORTANT]
> The **CUSTOM** and **CUSTOM DLL** protocols (printer parameter `PROTOCOLLO`) are supported. CUSTOM is the recommended one and is verified against real Java driver traffic. CUSTOM DLL is **experimental**: reconstructed from the behaviour of Custom's CeFdll/CeFCom libraries and not yet tested on a printer; the official JavaPOS driver does not support it (see [CUSTOM DLL protocol](#custom-dll-protocol)). `CUSTOM XON-XOFF` is not supported.

```typescript
// TCP
new CustomFiscalPrinter({ type: 'tcp', host: '192.168.1.50', port: 9100, timeout: 8000 });

// Serial / USB Virtual COM
new CustomFiscalPrinter({
  type: 'serial',
  path: process.platform === 'win32' ? 'COM3' : '/dev/ttyACM0',
  baudRate: 19200, dataBits: 8, parity: 'none', stopBits: 1
});

// Custom transport: any object implementing ITransport
new CustomFiscalPrinter(myTransport);
```

**Reconnection.** With `reconnect: true` (or `{ baseDelayMs, maxDelayMs, attempts }`) on a TCP or serial connection, the channel is reopened with exponential backoff when it dropped or after a read timeout. It reconnects only **before** sending a command, never in the middle of an exchange and never replaying a command already sent. After a reconnection the in-memory document state is reset and the printer emits `'reconnected'`: read the real state again (`getFiscalState()`) and, if a receipt was open, call `resetPrinter()`. The same behaviour is available for any transport with `new ReconnectingTransport(inner, options, onReconnect)`.

**Linux, USB:** Custom printers show up as `/dev/ttyACM*`. To use them without root, add the user to the `dialout` group or install a udev rule. For example, for a Kube II:

```
KERNEL=="ttyACM*", ATTRS{idVendor}=="0DD4", ATTRS{idProduct}=="2019", MODE="0666", SYMLINK+="KUBE_II"
```

## Client options

The constructor's second argument controls the driver's behaviour:

```typescript
new CustomFiscalPrinter(connection, {
  errorPolicy: 'java',      // 'java' (default) | 'strict'
  checksumPolicy: 'warn',   // 'warn' (default) | 'strict' | 'off'
  logger: console           // optional: { debug?, warn? }
});
```

| Option | Default | Description |
|---|---|---|
| `errorPolicy` | `'java'` | `'java'` mirrors the official driver, which does not propagate some errors on commands that do not move money (see [Error handling](#error-handling)). With `'strict'` every error throws. |
| `checksumPolicy` | `'warn'` | The official driver does not verify response checksums. With `'warn'` a mismatch is only logged; with `'strict'` it throws `CustomProtocolError`. |
| `logger` | — | `debug` receives TX/RX traffic in hex, useful for support; `warn` receives discarded responses, ignored errors, invalid checksums and documents that were not emitted. |
| `protocol` | `'custom'` | Protocol set on the printer: `'custom'` or `'custom-dll'` (experimental, see [CUSTOM DLL protocol](#custom-dll-protocol)). |
| `commandTable` | — | `'custom-dll'` only: response lengths, as the text of a `Command.cfg` or a map command (4 digits) → data bytes. Takes precedence over the built-in table. |
| `dllIdleMs` | `150` | `'custom-dll'` only: pause (ms) that closes a response of unknown length or shorter than expected. |
| `dllStrictLength` | `false` | `'custom-dll'` only: with `true`, a response of known length is read until all N data bytes arrive or the command times out (like the Custom libraries). |
| `documentStateChecks` | `true` | Enforces the operation sequence like the Java driver: for example, you cannot sell without opening a receipt or close it before payment. `false` disables the checks. |
| `identifyOnConnect` | `true` | Detects the model during `connect()`, as Java does. With `false`, detection happens on the first fiscal operation. |
| `autoIdentify` | `true` | With `false` the model is never detected: defaults are used and the closing command is always `3011`. |
| `statusPolling` | `true` | Polls the sensors every 2 s, like the Java driver's status thread; pass `{ intervalMs }` to change the interval, or `false` to disable it (see [Status events](#status-events)). |
| `checkTotal` | `true` | As in Java, which enables it on open: if `printRecTotal` receives `expectedTotalInCents`, the client compares it with the printer's total (`1003`) before payment. On mismatch it cancels the receipt and throws. |
| `deleteEmptyHeaderLines` | `false` | Like the Java property of the same name: `setHeaderLine` also sends `6301`. |
| `headerLineDelayMs` | `1200` | Pause after `setHeaderLine` on non-RX models, as in Java. |
| `pendingOperationDelayMs` | `2000` | Pause before waiting on `1513` after the Z-report and training mode changes. |
| `fusionZReport` | — | **Fusion** models only. As in Java, the Z-report does not send `2002`: the connection is closed, this function is called (it must run Custom's RT utility, which the Java driver reaches through the 32-bit `CeJRTZDll.dll` COM bridge on Windows, and return its code), then the connection is reopened and the client waits on `1513`. A negative code, or a missing option, throws `CustomOperationNotAllowedError` (114/208). |

Per-command timeouts are those of the Java driver (for example 30 s for closing and cutting, 90 s for refund and void, 180 s for the Z-report, 1800 s for DGFE printing).

---

## CUSTOM DLL protocol

> [!WARNING]
> **Experimental** support: reconstructed from the behaviour of Custom's CeFdll and CeFCom libraries and not yet tested on a real printer. The official JavaPOS driver does not support it.

If the printer is set to `PROTOCOLLO = 5 (CUSTOM DLL)` and you cannot switch to CUSTOM, enable it like this:

```typescript
import { readFileSync } from 'node:fs';

new CustomFiscalPrinter(
  { type: 'tcp', host: '192.168.1.50' },
  {
    protocol: 'custom-dll',
    // optional: response lengths read from a Custom Command.cfg
    commandTable: readFileSync('Command.cfg', 'latin1'),
    dllIdleMs: 150
  }
);
```

Differences from CUSTOM:

- the request uses the same frame, but with a fixed counter `00` and no trailing `NUL`;
- the response has no frame, counter, command echo or checksum: it is `ACK` followed by **N data bytes** (N depends on the command), or `NAK` followed by `ERRnn`. The driver therefore has to know the length of every response: it takes it from `commandTable` (the text of a `Command.cfg` or a map such as `{ '1109': 5 }`, which takes precedence) and otherwise from a built-in table;
- without a counter, **a late response cannot be recognised**: after a `CustomTimeoutError`, check the printer state before repeating a command;
- for commands with an unknown length, or with less data than expected, the response is considered complete after a pause of `dllIdleMs` ms (default 150) since the last byte;
- by default this reading is tolerant. With `dllStrictLength: true`, for commands of known length the driver always waits for all N data bytes until the command timeout, with no pause-based closing, exactly like the Custom libraries (CeFdll/CeFCom), and throws a `CustomTimeoutError` (with the received bytes in hex) if fewer arrive. Enable it only after checking with the logger that the lengths match your firmware: with wrong lengths every command waits for the full timeout;
- if the printer answers with STX/ETX frames the driver throws a `CustomProtocolError` with `suggestedProtocol: 'custom'`; conversely, with `protocol: 'custom'` (the default) and a printer set to CUSTOM DLL you get `BAD PRINTER PROTOCOL, SET CUSTOM` with `suggestedProtocol: 'custom-dll'`.

**Use `reconnect: true` with `protocol: 'custom-dll'`** (it is not enabled by default). Without a counter a late response cannot be recognised: if command A times out and its response arrives while command B is waiting, B takes A's response for its own and the two get out of step. With `reconnect: true`, after a timeout `ReconnectingTransport` marks the channel as suspect and reopens the connection **before** the next command (on TCP the late bytes stay on the old socket, which is discarded), so B starts from a clean channel; the printer emits `'reconnected'`. It does not make the command safe to repeat: on a `CustomTimeoutError` or `CustomConnectionError` with `sent: true` the outcome is unknown, so check the document state on the printer before repeating anything.

```typescript
new CustomFiscalPrinter(
  { type: 'tcp', host: '192.168.1.50', reconnect: true },
  { protocol: 'custom-dll' }
);
```

Lengths change between firmware versions. `logger.warn` reports `Lunghezza risposta diversa dalla tabella CUSTOM DLL` (with command, expected and received), `lunghezza non nota` (once per command) and empty responses of commands whose data the library uses (for example `1511 vuoto: stato RT non disponibile`): use them to tune `commandTable` on the real printer.

Commands used by the library whose length is unknown (read until a pause):

| Command | Use | Impact if the response is empty or wrong |
|---|---|---|
| `1014` | printer model | default values are used (22 columns, `3011`) |
| `1513` | wait for pending operations after Z | the wait may end early |
| `1517` | document state | state not available |
| `1520`, `1018`, `1115`, `1510` | diagnostics | data not available |
| `7012`, `7013` | diagnostics / VAT | data not available |
| `3023`–`3026`, `6430` | barcode, logo, header | only the ACK is needed: no impact |


## Concurrency

A fiscal printer executes one command at a time. The client guarantees that:

- **each command** is sent only after the previous one has been answered, even with concurrent calls on the same instance;
- **multi-command methods** (`beginFiscalReceipt`, `printRecItem`, `printRefundReceipt`, `printZReport`, …) are not interleaved with other calls;
- **`transaction(fn)`** reserves the printer for the whole of `fn`, so a periodic status poll cannot slip into the middle of a receipt. Nested calls do not deadlock, and the lock is released even if `fn` throws.

Use **a single instance** of `CustomFiscalPrinter` per physical printer.

## Status events

Like the Java driver, the client reads the sensors (`1109`) at regular intervals and emits `statusUpdate` only when something changes, using the JavaPOS event codes. Polls are skipped while a command or transaction is in progress, and suspended during Z-reports, X-reports and periodic reports. `statusPolling: false` disables polling.

```typescript
const printer = new CustomFiscalPrinter(connection);
printer.on('statusUpdate', (e) => {
  // e.code: 11 COVER_OPEN, 12 COVER_OK, 24 REC_EMPTY, 25 REC_NEAREMPTY, 26 REC_PAPEROK,
  //         21 JRN_EMPTY, 22 JRN_NEAREMPTY, 23 JRN_PAPEROK
  console.log(e.name);
});
await printer.connect(); // emits the initial state immediately
```

The timer does not keep the process alive and stops on `disconnect()`.

## Timeouts and late responses

Each packet carries a counter (01–99). If a response arrives after the timeout, it is discarded because its counter does not match the next command, and it is never attributed to the wrong command.

> [!IMPORTANT]
> A `CustomTimeoutError` does **not** mean the command was not executed: the printer may have emitted the document. The driver never retries commands automatically. Before repeating a fiscal operation, check the document state, for example with `getTicketData()`.

> Errors from a command exchange (`CustomTimeoutError`, `CustomConnectionError`, `CustomProtocolError`) carry a `sent` field: `true` when the command frame was fully handed to the transport (outcome **unknown**), `false` when the command never left and can be repeated safely.

---

## Error handling

| Class | When |
|---|---|
| `CustomFiscalError` | The printer replies with an error code. |
| `CustomTimeoutError` | No response within the timeout. |
| `CustomConnectionError` | Channel error: socket closed, serial port unplugged, write failed. |
| `CustomOperationNotAllowedError` | The operation is not allowed in the current state, with the same JPOS codes as the Java driver (`jposCode`, `extendedJposCode`): wrong sequence, fiscal day open, cover open or paper out before `setDate`/`setHeaderLine`, refund or void rejected by the printer. |
| `CustomProtocolError` | Invalid frame, non-transmittable character, receive buffer over the limit, bad checksum with `checksumPolicy: 'strict'`. |
| `RangeError` | Invalid input: non-integer or out-of-range amounts, VAT rate, department, lottery code and so on. Thrown **before** any command is sent. |

`CustomFiscalError` exposes:

- `code`: Custom error code (e.g. `16`);
- `kind`: category (`'PAPER_EMPTY'`, `'COVER_OPEN'`, `'BUSY'`, `'WRONG_STATE'`, `'FISCAL_MEMORY_FULL'`, …), derived from the official driver's mapping;
- `retryable`: `true` only for `BUSY`;
- `extendedCode`: extended code, read automatically with command `1015` when the printer replies `ERR99`;
- `command`, `rawError`.

```typescript
try {
  await printer.printRecTotal({ amountInCents: 400 });
} catch (err) {
  if (err instanceof CustomFiscalError && err.kind === 'PAPER_EMPTY') {
    // ask the operator to replace the paper roll
  }
}
```

**Ignored errors (`errorPolicy: 'java'`).** Like the official driver:

- error `5` is ignored on every command except sales (`3301x`), payments (`3004`, `3007`) and not-paid (`3005`);
- error `3` is ignored except on sales, refund/void (`7102A`, `7102R`) and invoice (`71023`);
- errors `5`, `56`, `57` and `85` are ignored on `30160`/`30161`.

The ignored error remains visible in `ParsedFrame.ignoredErrorCode` and is reported through `logger.warn`.

---

## Examples

### Printer status

```typescript
const s = await printer.getPrinterStatus();         // coverOpen, paperEmpty, paperNearEnd, …
const rt = await printer.getRTStatus();             // isRT, inService, trainingMode, serial numbers, activation, …
const ade = await printer.getRTConnectionStatus();  // outcome of the last transmission to the Revenue Agency
const caps = await printer.identify();              // model, description length, RT in service
const fiscal = await printer.getFiscalState();      // day open, non-fiscal document open, training mode
const totals = await printer.readTicketTotals();    // running total of the open receipt
const outcome = await printer.getDocumentStatus(12, 42); // document accepted/rejected/pending
```

### Daily closure

```typescript
// Z-report: closes the fiscal day, transmits the totals and waits for the
// transmission to finish (command 1513) before returning.
await printer.printZReport();
```

### Refund and void

As in the Java driver, a **refund** document is a receipt: once opened it stays open, you register the refunded items and then close it. Payment sends no command to the printer: it only updates the document state, and the document is closed by `endFiscalReceipt`.

```typescript
const docRef = { zReport: 12, ticketNumber: 42, date: '150526' }; // original document, date DDMMYY

await printer.transaction(async (tx) => {
  const r = await tx.beginFiscalReceipt({
    rtDocument: { type: 'refund', docRef, deviceSerial: '99MEY012345' }
  });
  if (!r.documentOpen) return;
  await tx.printRecItem({ description: 'Caffè', priceInCents: 120, vatRate: 1 });
  await tx.printRecTotal({ amountInCents: 120 });
  await tx.endFiscalReceipt();
});
```

A **void** is opened the same way with `type: 'void'`. If the printer completes the document by itself, `documentOpen` is `false`; otherwise close it with `endFiscalReceipt`.

`printRefundReceipt()` and `printVoidReceipt()` are shortcuts for these openings. They return `{ emitted, documentOpen, reason? }`.

- Before executing, the client asks the printer whether the operation is possible (`7101R`/`7101A`); if the printer refuses, `CustomOperationNotAllowedError` is thrown.
- Linked refund and void (`7101R`/`7101A`) require the RT to be in service. Without an RT in service, `refund: true` opens a refund document with `7102600000`, as in Java.
- Alternatively, use the JavaPOS codes: `directIO(-95010, [receipt, z], [serial, 'YYYYMMDD'])` for a refund, `-95011` for a void, followed by `beginFiscalReceipt()`.

### Simplified invoice

```typescript
await printer.transaction(async (tx) => {
  await tx.beginFiscalReceipt({
    invoice: {
      number: 0,                       // 0 = printer's automatic numbering
      taxId: '01234567890',            // customer VAT number or tax code
      customerLines: ['Rossi S.r.l.', 'Via Roma 1', '00100 Roma']
    }
  });
  await tx.printRecItem({ description: 'Consulenza', priceInCents: 10000, vatRate: 1 });
  await tx.printRecTotal({ amountInCents: 10000, description: 'Bonifico' }); // customer data is printed here
  await tx.endFiscalReceipt();
});
```

### Other receipt operations

These are used with an open receipt, between `beginFiscalReceipt` and `endFiscalReceipt`. The exception is `resetPrinter`, whose purpose is to cancel a document left open.

```typescript
await printer.printRecItemVoid({ description: 'Caffè', priceInCents: 120 });  // void an item
await printer.printRecRefund({ description: 'Reso', amountInCents: 120 });     // item refund
await printer.printRecSubtotalAdjustment('DISCOUNT', 'Sconto 10%', 40);        // subtotal discount
await printer.printRecMessage('Punti fedeltà: 120');                           // message line
await printer.printRecNotPaid('Non riscosso', 500);                            // not-paid amount
await printer.resetPrinter();                                                  // cancel the open document, as in Java
```

### Non-fiscal document

```typescript
import { Esc } from '@lucaoliano/custom-fiscal-printer';

await printer.transaction(async (tx) => {
  await tx.beginNonFiscal({ printHeader: true });
  await tx.printNormal(Esc.alignCenter(Esc.bold('REPORT DI TURNO')));
  await tx.printNormal(Esc.doubleWidth('PUNTI: 500'));
  await tx.printNormal(Esc.barcode('EAN13', '8012345678901'));
  await tx.printNormal(Esc.feed(2));
  await tx.endNonFiscal();
});
```

### Cash drawer and display

```typescript
await printer.openDrawer();                        // as in Java: never throws, errors are logged
const isOpen = await printer.getDrawerOpened();    // state read with 7108

await printer.displayTextAt(0, 0, 'TOTALE      4,00 EUR');
await printer.displayText(' EUR');                 // continues from the cursor position
await printer.clearDisplay();                      // clears the display and homes the cursor
```

The display works as in Java. It is a 2-line × 20-character area with a cursor: `displayText` writes from the cursor position over the existing content and scrolls the lines if the text does not fit. As in Java, `clearText()` only homes the cursor without erasing the text; use `clearDisplay()` to clear the display.

While a receipt is open, `printNormal` prints fiscal message lines (`3002`), like the Java driver; outside a document it throws.

### Commands not covered by the API

```typescript
const reply = await printer.directIO('1008'); // send a raw Custom command
```

---

## Text and characters

The printer accepts Latin-1 characters. The `€` sign is converted automatically, and the most common typographic characters are transliterated (`’ “ ” – …` and special spaces). Any other character outside Latin-1, or any control character, throws instead of being sent. In particular, a `0x02`/`0x03` byte inside a description would truncate the packet.

---

## Emulator

`@lucaoliano/custom-fiscal-printer/emulator` is a stateful emulator of a Custom RT printer, for developing and testing without hardware. It is **not** part of the main entry point, so it never ends up in an application bundle by accident.

> **What it is and is not.** It reproduces this library's reading of the protocol (commands, payload layouts, response offsets), not the behaviour of a real Q3X-F. Where the library cannot say what the device would answer, the emulator makes an explicit assumption (marked "Ipotesi" in the source). Passing against the emulator proves that client and emulator agree, not that a real printer does. Daily receipt counter (`1004`) and Z number (`1104`) semantics, payment form indices, 0 % VAT handling and the refund/void replies are still unverified on hardware.

What it models: document state (sale, partial payment, paid, emitted-but-not-cut, non-fiscal), item totals computed from the `33011` lines (so the `1003` total check is real), payments with change on cash only, the daily receipt counter, Z numbering, X/Z reports, refund and void documents referencing an emitted document, paper and cover status. It is strict: an unknown command is answered with an error (ERR09) and recorded in `unknownCommands`, never with a silent acknowledgement. Assert that the list is empty after a flow.

```typescript
import { CustomFiscalPrinter } from '@lucaoliano/custom-fiscal-printer';
import { EmulatedPrinter, EmulatorTransport, startEmulatorServer } from '@lucaoliano/custom-fiscal-printer/emulator';

// In process, no sockets
const emu = new EmulatedPrinter();
const printer = new CustomFiscalPrinter(new EmulatorTransport(emu), { statusPolling: false });

// Or over TCP, like an Ethernet printer
const server = await startEmulatorServer({}, { port: 9100 }); // 127.0.0.1 by default
```

Or from the command line (`npx custom-fiscal-emulator --help`):

```bash
custom-fiscal-emulator --port 9100 --verbose --fault 3011:lose-reply
```

**CUSTOM DLL mode.** `new EmulatedPrinter({ protocol: 'custom-dll' })` (also accepted by `startEmulatorServer`; `EmulatorTransport` follows the printer it wraps) and `--protocol custom-dll` on the command line emulate a printer set to `PROTOCOLLO = 5`. The request is the same frame (a trailing `NUL` and any counter are accepted and ignored); a success is `ACK` + the same data CUSTOM would carry, padded with spaces or truncated to the length in `CUSTOM_DLL_RESPONSE_LENGTHS` (commands not in the table are sent as they are), an error is `NAK` + `ERRnn`. The client is created with `protocol: 'custom-dll'`. The emulator tests run the main flows in both protocols.

**Fault injection** is the reason to use it: `emu.inject(prefix, fault, times)`.

| Fault | The command is executed? | What the client sees |
|:---|:---|:---|
| `error` (`code`, `extendedCode`) | no | `CustomFiscalError` |
| `lose-command` | no | connection closed, `sent: true` |
| `lose-reply` | **yes** | connection closed, `sent: true` (unknown outcome) |
| `truncate-reply` | yes | half a frame, then the connection closes |
| `silence` | yes | `CustomTimeoutError`, `sent: true` |
| `delay` (`ms`) | yes | late reply, or a timeout if longer than the client's |
| `split-reply` (`ms`) | yes | the reply arrives in two parts, `ms` apart (over TCP; in process it arrives whole) |
| `dll-length` (`delta`), CUSTOM DLL only | yes | `delta` data bytes more (>0) or fewer (<0) than the table: with fewer, the read closes on the idle pause (logger warning) or, with `dllStrictLength`, times out; the extra bytes are ignored |

On the command line: `--fault 1003:split-reply:300` and `--fault 1003:dll-length:-5`. With `split-reply` a non-strict DLL read closes on the pause and returns incomplete data; with `dllStrictLength: true` the reply is complete.

`lose-command` and `lose-reply` look the same to the client; only the emulator knows whether a document was emitted, which is what makes it possible to test idempotency and reconciliation. `emu.setPaper()`, `emu.setCoverOpen()` and `emu.setRtInService()` change the hardware state, `emu.documents` lists what was emitted and `emu.snapshot()` the counters.

The emulator has no authentication and binds to `127.0.0.1`: do not expose it.

## Development

```bash
npm install
npm run build   # compiles to dist/
npm test        # unit and integration tests (no printer needed)
```

The tests use `MockTransport` and a local TCP server that simulates the printer.

## Releasing

Maintainers only. Run the **Bump Version & Release** workflow manually from `main` (Actions tab) and choose `patch`, `minor` or `major`. It tests, bumps the version, pushes the tag, then publishes to npm through [Trusted Publishing](https://docs.npmjs.com/trusted-publishers) (OIDC, no tokens, provenance attached automatically) and creates the GitHub Release. Re-running is safe: a version already on npm is skipped.

## License

[MIT](LICENSE). The official JavaPOS driver and Custom's native libraries are not included in this repository and remain subject to the manufacturer's licence.
