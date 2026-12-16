import type { ArchMode } from "./constants";

/**
 * WebSASM Virtual I/O Trap ABI (host-side implementation).
 * Keep these opcodes strictly in sync with `ide/src/engine/macros/io64.inc` and `io.inc`.
 */
export const WEBSASM_INT_IO = 0x80;
export const MAX_STRING_LENGTH = 65_536;

export const IO_SYSCALL = {
  PRINT_DEC: 1,
  PRINT_UDEC: 2,
  PRINT_HEX: 3,
  PRINT_CHAR: 4,
  PRINT_STRING: 5,
  NEWLINE: 6,

  GET_DEC: 10,
  GET_UDEC: 11,
  GET_HEX: 12,
  GET_CHAR: 13,
  GET_STRING: 14,
} as const;

export type ByteSize = 1 | 2 | 4 | 8;

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

export function validateByteSize(size: number): ByteSize {
  if (size === 1 || size === 2 || size === 4 || size === 8) {
    return size;
  }
  throw new Error(`Invalid I/O operand size: ${size} (expected 1, 2, 4, or 8)`);
}

export function formatSignedDec(value: bigint, byteSize: number): string {
  const size = validateByteSize(byteSize);
  return BigInt.asIntN(size * 8, value).toString(10);
}

export function formatUnsignedDec(value: bigint, byteSize: number): string {
  const size = validateByteSize(byteSize);
  return BigInt.asUintN(size * 8, value).toString(10);
}

export function formatHex(value: bigint, byteSize: number): string {
  const size = validateByteSize(byteSize);
  return BigInt.asUintN(size * 8, value).toString(16);
}

export function parseSignedDec(token: string, byteSize: number): bigint {
  const size = validateByteSize(byteSize);
  const trimmed = token.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new Error(`Invalid signed decimal input: "${trimmed}"`);
  }
  const bits = size * 8;
  return BigInt.asIntN(64, BigInt.asIntN(bits, BigInt(trimmed)));
}

export function parseUnsignedDec(token: string, byteSize: number): bigint {
  const size = validateByteSize(byteSize);
  const trimmed = token.trim();
  if (!/^\+?\d+$/.test(trimmed)) {
    throw new Error(`Invalid unsigned decimal input: "${trimmed}"`);
  }
  const bits = size * 8;
  return BigInt.asIntN(64, BigInt.asUintN(bits, BigInt(trimmed)));
}

export function parseHex(token: string, byteSize: number): bigint {
  const size = validateByteSize(byteSize);
  const trimmed = token.trim();
  const match = trimmed.match(/^(?:0[xX])?([0-9a-fA-F]+)$/);
  if (!match) {
    throw new Error(`Invalid hexadecimal input: "${trimmed}"`);
  }
  const bits = size * 8;
  return BigInt.asIntN(64, BigInt.asUintN(bits, BigInt("0x" + match[1])));
}

/**
 * Buffered stdin stream for pre-supplied console input.
 */
export class StdinBuffer {
  private input: string;
  private cursor = 0;

  constructor(input = "") {
    this.input = input;
  }

  reset(input: string): void {
    this.input = input;
    this.cursor = 0;
  }

  remaining(): string {
    return this.input.slice(this.cursor);
  }

  readToken(label: string): string {
    while (
      this.cursor < this.input.length &&
      /\s/.test(this.input[this.cursor]!)
    ) {
      this.cursor++;
    }
    if (this.cursor >= this.input.length) {
      throw new Error(`Unexpected end of input while reading ${label}`);
    }
    const start = this.cursor;
    while (
      this.cursor < this.input.length &&
      !/\s/.test(this.input[this.cursor]!)
    ) {
      this.cursor++;
    }
    return this.input.slice(start, this.cursor);
  }

  readChar(): number {
    if (this.cursor >= this.input.length) {
      throw new Error("Unexpected end of input while reading GET_CHAR");
    }
    const ch = this.input.charCodeAt(this.cursor);
    this.cursor++;
    return ch & 0xff;
  }

  /**
   * Reads a line up to `'\n'` (or EOF), returning at most `maxBytes - 1`
   * UTF-8 bytes followed by a 0x00 null terminator.
   */
  readLineBytes(maxBytes: number): Uint8Array {
    if (maxBytes <= 0) {
      return new Uint8Array(0);
    }

    const start = this.cursor;
    while (
      this.cursor < this.input.length &&
      this.input[this.cursor] !== "\n"
    ) {
      this.cursor++;
    }

    let line = this.input.slice(start, this.cursor);
    if (this.cursor < this.input.length && this.input[this.cursor] === "\n") {
      this.cursor++;
    }
    if (line.endsWith("\r")) {
      line = line.slice(0, -1);
    }

    const encoded = textEncoder.encode(line);
    const copyLen = Math.min(encoded.length, maxBytes - 1);
    const result = new Uint8Array(copyLen + 1);
    result.set(encoded.subarray(0, copyLen), 0);
    result[copyLen] = 0;
    return result;
  }
}

/**
 * Reads a null-terminated string byte-by-byte from emulated memory so we never
 * overshoot into an adjacent unmapped page past the 0x00 terminator.
 */
export function readNullTerminatedString(
  emu: any,
  addr: number,
  maxLength = MAX_STRING_LENGTH
): string {
  const bytes: number[] = [];
  for (let i = 0; i < maxLength; i++) {
    const chunk = emu.mem_read(addr + i, 1) as Uint8Array;
    const byte = chunk[0]!;
    if (byte === 0) {
      return textDecoder.decode(new Uint8Array(bytes));
    }
    bytes.push(byte);
  }
  throw new Error(
    `PRINT_STRING exceeded maximum length (${maxLength} bytes) without null terminator`
  );
}

export interface IoCallbacks {
  onStdout: (text: string) => void;
  stdin?: StdinBuffer;
  arch?: ArchMode;
  onError?: (err: Error) => void;
}

/**
 * Registers Unicorn's `HOOK_INTR` handler for `int 0x80` virtual I/O traps.
 */
export function attachIoHook(
  uc: any,
  emu: any,
  callbacks: IoCallbacks
): void {
  const stdin = callbacks.stdin ?? new StdinBuffer();
  const is32 = callbacks.arch === "x86";

  const readArg = (reg64: number, reg32: number): bigint =>
    is32
      ? BigInt(emu.reg_read_i32(reg32) >>> 0)
      : BigInt(emu.reg_read_i64(reg64));

  const writeReturn = (val: bigint): void => {
    if (is32) {
      emu.reg_write_i32(uc.X86_REG_EAX, Number(BigInt.asIntN(32, val)));
    } else {
      emu.reg_write_i64(uc.X86_REG_RAX, val);
    }
  };

  emu.hook_add(uc.HOOK_INTR, (_handle: unknown, intno: number) => {
    if (intno !== WEBSASM_INT_IO) return;

    try {
      const opcode = Number(readArg(uc.X86_REG_RAX, uc.X86_REG_EAX));
      const arg1 = readArg(uc.X86_REG_RDI, uc.X86_REG_EDI);
      const arg2 = Number(readArg(uc.X86_REG_RSI, uc.X86_REG_ESI));

      switch (opcode) {
        case IO_SYSCALL.PRINT_DEC:
          callbacks.onStdout(formatSignedDec(arg1, arg2));
          break;

        case IO_SYSCALL.PRINT_UDEC:
          callbacks.onStdout(formatUnsignedDec(arg1, arg2));
          break;

        case IO_SYSCALL.PRINT_HEX:
          callbacks.onStdout(formatHex(arg1, arg2));
          break;

        case IO_SYSCALL.PRINT_CHAR:
          callbacks.onStdout(String.fromCharCode(Number(arg1 & 0xffn)));
          break;

        case IO_SYSCALL.PRINT_STRING:
          callbacks.onStdout(readNullTerminatedString(emu, Number(arg1)));
          break;

        case IO_SYSCALL.NEWLINE:
          callbacks.onStdout("\n");
          break;

        case IO_SYSCALL.GET_DEC: {
          const val = parseSignedDec(stdin.readToken("GET_DEC"), arg2);
          writeReturn(val);
          break;
        }

        case IO_SYSCALL.GET_UDEC: {
          const val = parseUnsignedDec(stdin.readToken("GET_UDEC"), arg2);
          writeReturn(val);
          break;
        }

        case IO_SYSCALL.GET_HEX: {
          const val = parseHex(stdin.readToken("GET_HEX"), arg2);
          writeReturn(val);
          break;
        }

        case IO_SYSCALL.GET_CHAR: {
          const ch = BigInt(stdin.readChar());
          writeReturn(ch);
          break;
        }

        case IO_SYSCALL.GET_STRING: {
          const maxBytes = arg2;
          if (maxBytes <= 0) {
            throw new Error(`GET_STRING maxsz must be > 0 (got ${maxBytes})`);
          }
          const lineBytes = stdin.readLineBytes(maxBytes);
          emu.mem_write(Number(arg1), lineBytes);
          break;
        }

        default:
          throw new Error(`Unknown WebSASM I/O syscall opcode: ${opcode}`);
      }
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err));
      emu.emu_stop();
      if (callbacks.onError) {
        callbacks.onError(error);
      } else {
        throw error;
      }
    }
  });
}
