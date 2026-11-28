/**
 * CustomFiscalPrinter - Modulo Node.js & TypeScript per Stampanti Fiscali Custom
 */

export { CustomFiscalPrinter, formatJavaPad5, getCmdTimeoutMs } from './client/fiscal-printer.js';
export { Mutex } from './utils/mutex.js';

// Trasporti
export { type ITransport, type ReadRequest } from './transports/transport.interface.js';
export { TcpTransport } from './transports/tcp.transport.js';
export { SerialTransport } from './transports/serial.transport.js';
export { MockTransport, type MockHandler, type MockTransportOptions } from './transports/mock.transport.js';
export { ReconnectingTransport, type ReconnectOptions } from './transports/reconnecting.transport.js';

// Protocollo e formattazione
export { parseCommandCfg, CUSTOM_DLL_RESPONSE_LENGTHS } from './protocol/custom-dll.js';
export {
  calculateChecksum,
  buildFrame,
  parseResponse,
  type ParsedFrame
} from './protocol/frame.js';
export { Esc, ESC, parseEscSequenceLine, type FormattedPrintLine, type EscOp, type EscFilterMode, type EscParseOptions, type EscBarcodeOptions } from './protocol/esc-sequences.js';
export {
  replaceEuroCharacter,
  sanitizeText,
  formatPrice,
  formatQuantity,
  formatDepartment,
  formatVat,
  formatDescription,
  formatDynamicDescription,
  formatDateDDMMYY,
  formatNumberPad,
  formatQty,
  formatSinglePrice
} from './utils/formatters.js';

// Tipi e opzioni
export {
  type ConnectionOptions,
  type TcpConnectionOptions,
  type SerialConnectionOptions,
  type MockConnectionOptions,
  type PrinterStatus,
  type RTStatus,
  type PrinterCapabilities,
  type RTConnectionStatus,
  type DGFEInfo,
  type FiscalItem,
  type AdjustmentType,
  type ItemAdjustment,
  type FiscalPayment,
  type FiscalReceiptOptions,
  type DocumentReference,
  type RefundOptions,
  type VoidOptions,
  type InvoiceOptions,
  type InvoiceReceiptOptions,
  type DocumentEmissionResult,
  type RtDocumentOptions,
  type BeginReceiptResult,
  type PrinterStatusUpdateEvent,
  type ItemVoid,
  type AdjustmentKind,
  type NonFiscalOptions,
  type TextAlignment,
  type TextStyle,
  type BarcodeType,
  type BarcodeOptions,
  type ErrorPolicy,
  type ChecksumPolicy,
  type PrinterLogger,
  type PrinterOptions
} from './types.js';
export { isIgnoredByJavaDriver } from './client/fiscal-printer.js';

// Errori
export {
  CustomFiscalError,
  CustomConnectionError,
  CustomProtocolError,
  CustomTimeoutError,
  CustomOperationNotAllowedError,
  CUSTOM_ERROR_DESCRIPTIONS,
  type CustomErrorKind,
  classifyCustomError
} from './errors.js';
