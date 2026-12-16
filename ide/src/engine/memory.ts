import type { ArchMode, XmmRegisterEntry } from "./constants";

export type WatchSize = 1 | 2 | 4 | 8;
export type WatchFormat =
  | "smart"
  | "hex"
  | "bin"
  | "char"
  | "int"
  | "uint"
  | "float";

export interface WatchRequest {
  id: string;
  expr: string;
  size: WatchSize;
  format: WatchFormat;
  arraySize: number;
  isAddress: boolean;
}

export interface WatchValue {
  id: string;
  expr: string;
  address: string | null;
  value: string;
  error?: string;
}

export interface StackSlot {
  address: string;
  offsetLabel: string;
  hex: string;
  dec: string;
}

export interface SymbolEntry {
  name: string;
  address: string;
  section: string;
}

export const MAX_WATCH_ARRAY_SIZE = 64;

const textDecoder = new TextDecoder("utf-8");

export function clampArraySize(arraySize: number): number {
  if (!Number.isFinite(arraySize) || arraySize < 1) return 1;
  return Math.min(Math.floor(arraySize), MAX_WATCH_ARRAY_SIZE);
}

/**
 * Resolves a watch expression (`bonus`, `[bonus]`, `buf+4`, `0x100060`, `rsp+8`)
 * to a virtual address using NASM map symbols and current CPU registers.
 */
export function resolveWatchAddress(
  rawExpr: string,
  symbols: Record<string, number>,
  registers: Record<string, string>
): number | null {
  let expr = rawExpr.trim();
  if (!expr) return null;

  if (expr.startsWith("[") && expr.endsWith("]")) {
    expr = expr.slice(1, -1).trim();
  }

  const match = expr.match(
    /^([A-Za-z0-9_.?@$]+)(?:\s*([+-])\s*(0[xX][0-9A-Fa-f]+|\d+))?$/
  );
  if (!match) return null;

  const baseToken = match[1]!;
  const op = match[2];
  const offsetToken = match[3];

  let baseAddr: number | null = null;

  if (/^0[xX][0-9A-Fa-f]+$/.test(baseToken)) {
    baseAddr = parseInt(baseToken, 16);
  } else if (/^\d+$/.test(baseToken)) {
    baseAddr = parseInt(baseToken, 10);
  } else if (symbols[baseToken] !== undefined) {
    baseAddr = symbols[baseToken]!;
  } else {
    const upper = baseToken.toUpperCase();
    if (registers[upper] !== undefined) {
      baseAddr = Number(BigInt(registers[upper]!));
    } else {
      const symKey = Object.keys(symbols).find(
        (k) => k.toLowerCase() === baseToken.toLowerCase()
      );
      if (symKey !== undefined) {
        baseAddr = symbols[symKey]!;
      }
    }
  }

  if (baseAddr === null || !Number.isFinite(baseAddr)) return null;

  if (op && offsetToken) {
    const offset = /^0[xX]/.test(offsetToken)
      ? parseInt(offsetToken, 16)
      : parseInt(offsetToken, 10);
    return op === "+" ? baseAddr + offset : baseAddr - offset;
  }

  return baseAddr;
}

function formatCharByte(byte: number): string {
  if (byte >= 0x20 && byte <= 0x7e) {
    return `'${String.fromCharCode(byte)}'`;
  }
  return `'\\x${byte.toString(16).padStart(2, "0")}'`;
}

function formatSingleScalar(
  val: bigint,
  size: WatchSize,
  format: WatchFormat
): string {
  if (format === "hex") {
    return "0x" + BigInt.asUintN(size * 8, val).toString(16).padStart(size * 2, "0");
  }
  if (format === "bin") {
    return "0b" + BigInt.asUintN(size * 8, val).toString(2).padStart(size * 8, "0");
  }
  if (format === "char") {
    return formatCharByte(Number(val & 0xffn));
  }
  if (format === "uint") {
    return BigInt.asUintN(size * 8, val).toString(10);
  }
  if (format === "float") {
    if (size !== 4 && size !== 8) {
      return "N/A (use d or q)";
    }
    const buf = new ArrayBuffer(size);
    const view = new DataView(buf);
    if (size === 4) {
      view.setUint32(0, Number(BigInt.asUintN(32, val)), true);
      return String(view.getFloat32(0, true));
    }
    view.setBigUint64(0, BigInt.asUintN(64, val), true);
    return String(view.getFloat64(0, true));
  }
  // "int" and "smart" scalar fallback -> signed decimal
  return BigInt.asIntN(size * 8, val).toString(10);
}

function looksLikePrintableAscii(bytes: Uint8Array): boolean {
  const nulIdx = bytes.indexOf(0);
  const len = nulIdx === -1 ? bytes.length : nulIdx;
  if (len === 0) return false;
  for (let i = 0; i < len; i++) {
    const b = bytes[i]!;
    if (!(b >= 0x20 && b <= 0x7e) && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
      return false;
    }
  }
  return true;
}

/**
 * Formats raw memory bytes according to the requested operand size, format,
 * and optional array element count.
 */
export function formatMemoryBytes(
  bytes: Uint8Array,
  size: WatchSize,
  format: WatchFormat,
  arraySize = 1
): string {
  const count = clampArraySize(arraySize);

  if (format === "smart" && size === 1 && looksLikePrintableAscii(bytes)) {
    const slice =
      count > 1
        ? bytes.subarray(0, Math.min(count, bytes.length))
        : (() => {
            const nulIdx = bytes.indexOf(0);
            return nulIdx === -1 ? bytes : bytes.subarray(0, nulIdx);
          })();
    const decoded = textDecoder.decode(slice).replace(/[^\x20-\x7e]/g, ".");
    return `"${decoded}"`;
  }

  if (format === "char") {
    if (count > 1) {
      const slice = bytes.subarray(0, Math.min(count, bytes.length));
      const decoded = textDecoder.decode(slice).replace(/[^\x20-\x7e]/g, ".");
      return `"${decoded}"`;
    }
    if (bytes.length < 1) {
      throw new Error("Expected at least 1 byte");
    }
    return formatCharByte(bytes[0]!);
  }

  if (format === "float" && size !== 4 && size !== 8) {
    return "N/A (use d or q)";
  }

  const needed = size * count;
  if (bytes.length < needed) {
    throw new Error(`Expected at least ${needed} bytes, got ${bytes.length}`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, needed);
  const items: string[] = [];

  for (let i = 0; i < count; i++) {
    const byteOffset = i * size;
    if (format === "float") {
      const f =
        size === 4
          ? view.getFloat32(byteOffset, true)
          : view.getFloat64(byteOffset, true);
      items.push(String(f));
      continue;
    }

    let val: bigint;
    if (size === 1) {
      val = BigInt(view.getUint8(byteOffset));
    } else if (size === 2) {
      val = BigInt(view.getUint16(byteOffset, true));
    } else if (size === 4) {
      val = BigInt(view.getUint32(byteOffset, true));
    } else {
      val = view.getBigUint64(byteOffset, true);
    }
    items.push(formatSingleScalar(val, size, format));
  }

  return count === 1 ? items[0]! : `[${items.join(", ")}]`;
}

/**
 * Evaluates a single watch request against symbols, registers, and emulated RAM.
 * - When `isAddress` is false: reads memory for symbols (`bonus`, `arr`), or
 *   formats direct register/numeric values (`rax`, `42`).
 * - When `isAddress` is true: evaluates the expression's VALUE as a memory
 *   address (e.g. `0x100060`, `rsp`, a pointer variable `ptr` holding an
 *   address) and dereferences it; non-address values error out cleanly.
 */
function xmmHexToLittleEndianBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, "").padStart(32, "0");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    const pos = 30 - i * 2;
    bytes[i] = parseInt(clean.slice(pos, pos + 2), 16) || 0;
  }
  return bytes;
}

export function evaluateWatchRequest(
  req: WatchRequest,
  symbols: Record<string, number>,
  registers: Record<string, string>,
  readMemory: (addr: number, length: number) => Uint8Array,
  xmmRegisters?: XmmRegisterEntry[],
  arch: ArchMode = "x64"
): WatchValue {
  const trimmed = req.expr.trim();
  const count = clampArraySize(req.arraySize);

  if (!trimmed) {
    return {
      id: req.id,
      expr: req.expr,
      address: null,
      value: "",
      error: "Empty expression",
    };
  }

  // If NOT an address watch, direct registers and numeric literals format their own value
  if (!req.isAddress && !trimmed.startsWith("[")) {
    const upper = trimmed.toUpperCase();
    if (registers[upper] !== undefined) {
      const regVal = BigInt(registers[upper]!);
      return {
        id: req.id,
        expr: req.expr,
        address: null,
        value: formatSingleScalar(regVal, req.size, req.format),
      };
    }

    const xmm = xmmRegisters?.find((entry) => entry.name === upper);
    if (xmm) {
      const bytes = xmmHexToLittleEndianBytes(xmm.hex);
      const maxCount = Math.max(1, Math.min(count, Math.floor(16 / req.size)));
      return {
        id: req.id,
        expr: req.expr,
        address: null,
        value: formatMemoryBytes(bytes, req.size, req.format, maxCount),
      };
    }

    if (/^0[xX][0-9A-Fa-f]+$/.test(trimmed) || /^[+-]?\d+$/.test(trimmed)) {
      const numVal = BigInt(trimmed);
      return {
        id: req.id,
        expr: req.expr,
        address: null,
        value: formatSingleScalar(numVal, req.size, req.format),
      };
    }
  }

  let addr: number | null = null;

  if (req.isAddress) {
    // Dereference mode: if expression references a symbol, read the 64-bit pointer
    // stored IN that variable rather than the symbol's own address.
    const inner =
      trimmed.startsWith("[") && trimmed.endsWith("]")
        ? trimmed.slice(1, -1).trim()
        : trimmed;
    const match = inner.match(
      /^([A-Za-z0-9_.?@$]+)(?:\s*([+-])\s*(0[xX][0-9A-Fa-f]+|\d+))?$/
    );
    if (!match) {
      return {
        id: req.id,
        expr: req.expr,
        address: null,
        value: "",
        error: "Invalid address expression",
      };
    }

    const baseToken = match[1]!;
    const op = match[2];
    const offsetToken = match[3];
    const offset =
      op && offsetToken
        ? BigInt(
            /^0[xX]/.test(offsetToken)
              ? parseInt(offsetToken, 16)
              : parseInt(offsetToken, 10)
          ) * (op === "+" ? 1n : -1n)
        : 0n;

    let ptrVal: bigint | null = null;

    if (/^0[xX][0-9A-Fa-f]+$/.test(baseToken) || /^\d+$/.test(baseToken)) {
      ptrVal = BigInt(baseToken);
    } else if (registers[baseToken.toUpperCase()] !== undefined) {
      ptrVal = BigInt(registers[baseToken.toUpperCase()]!);
    } else {
      const symKey =
        symbols[baseToken] !== undefined
          ? baseToken
          : Object.keys(symbols).find(
              (k) => k.toLowerCase() === baseToken.toLowerCase()
            );
      if (symKey !== undefined) {
        try {
          const ptrSize = arch === "x86" ? 4 : 8;
          const symBytes = readMemory(symbols[symKey]!, ptrSize);
          const dv = new DataView(
            symBytes.buffer,
            symBytes.byteOffset,
            ptrSize
          );
          ptrVal =
            ptrSize === 4
              ? BigInt(dv.getUint32(0, true))
              : dv.getBigUint64(0, true);
        } catch {
          return {
            id: req.id,
            expr: req.expr,
            address: null,
            value: "",
            error: "Not a valid address",
          };
        }
      }
    }

    if (ptrVal === null) {
      return {
        id: req.id,
        expr: req.expr,
        address: null,
        value: "",
        error: "Unknown symbol or address",
      };
    }

    const target = ptrVal + offset;
    if (target <= 0n || target > BigInt(Number.MAX_SAFE_INTEGER)) {
      return {
        id: req.id,
        expr: req.expr,
        address: "0x" + BigInt.asUintN(64, target).toString(16),
        value: "",
        error: "Not a valid address",
      };
    }
    addr = Number(target);
  } else {
    addr = resolveWatchAddress(req.expr, symbols, registers);
  }

  if (addr === null) {
    return {
      id: req.id,
      expr: req.expr,
      address: null,
      value: "",
      error: "Unknown symbol or address",
    };
  }

  const addrHex = "0x" + addr.toString(16);
  try {
    if (req.format === "smart" && req.size === 1) {
      if (count > 1) {
        const bytes = readMemory(addr, count);
        return {
          id: req.id,
          expr: req.expr,
          address: addrHex,
          value: formatMemoryBytes(bytes, 1, "smart", count),
        };
      }
      // Read up to 64 bytes one-by-one until NUL so Smart can detect C strings safely
      const buf: number[] = [];
      for (let i = 0; i < MAX_WATCH_ARRAY_SIZE; i++) {
        const byte = readMemory(addr + i, 1)[0]!;
        buf.push(byte);
        if (byte === 0) break;
      }
      return {
        id: req.id,
        expr: req.expr,
        address: addrHex,
        value: formatMemoryBytes(new Uint8Array(buf), 1, "smart", 1),
      };
    }

    if (req.format === "char") {
      const bytes = readMemory(addr, count);
      return {
        id: req.id,
        expr: req.expr,
        address: addrHex,
        value: formatMemoryBytes(bytes, req.size, "char", count),
      };
    }

    const bytes = readMemory(addr, req.size * count);
    return {
      id: req.id,
      expr: req.expr,
      address: addrHex,
      value: formatMemoryBytes(bytes, req.size, req.format, count),
    };
  } catch {
    return {
      id: req.id,
      expr: req.expr,
      address: addrHex,
      value: "",
      error: req.isAddress ? "Not a valid address" : "Unmapped memory",
    };
  }
}
