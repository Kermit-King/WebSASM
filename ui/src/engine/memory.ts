export type WatchSize = 1 | 2 | 4 | 8;
export type WatchFormat = "dec" | "udec" | "hex" | "ascii";

export interface WatchRequest {
  id: string;
  expr: string;
  size: WatchSize;
  format: WatchFormat;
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

const textDecoder = new TextDecoder("utf-8");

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

  // Strip optional surrounding brackets like `[bonus]` or `[rsp + 8]`
  if (expr.startsWith("[") && expr.endsWith("]")) {
    expr = expr.slice(1, -1).trim();
  }

  // Match `<base>` optionally followed by `+ <offset>` or `- <offset>`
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
    // Case-insensitive lookup for registers or symbols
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

/**
 * Formats raw memory bytes according to the requested operand size and format.
 */
export function formatMemoryBytes(
  bytes: Uint8Array,
  size: WatchSize,
  format: WatchFormat
): string {
  if (format === "ascii") {
    const nulIdx = bytes.indexOf(0);
    const slice = nulIdx === -1 ? bytes : bytes.subarray(0, nulIdx);
    const decoded = textDecoder.decode(slice).replace(/[^\x20-\x7e]/g, ".");
    return `"${decoded}"`;
  }

  if (bytes.length < size) {
    throw new Error(`Expected at least ${size} bytes, got ${bytes.length}`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  let val: bigint;
  if (size === 1) {
    val = BigInt(view.getUint8(0));
  } else if (size === 2) {
    val = BigInt(view.getUint16(0, true));
  } else if (size === 4) {
    val = BigInt(view.getUint32(0, true));
  } else {
    val = view.getBigUint64(0, true);
  }

  if (format === "hex") {
    return "0x" + BigInt.asUintN(size * 8, val).toString(16).padStart(size * 2, "0");
  }
  if (format === "dec") {
    return BigInt.asIntN(size * 8, val).toString(10);
  }
  return BigInt.asUintN(size * 8, val).toString(10);
}
