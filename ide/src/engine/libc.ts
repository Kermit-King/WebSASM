import {
  HEAP_ADDR,
  HEAP_SIZE,
  LIBC_STUB_ADDR,
  LIBC_STUB_STRIDE,
  WEBSASM_INT_LIBC,
  type ArchMode,
} from "./constants";
import { readNullTerminatedString, StdinBuffer } from "./io";

const textEncoder = new TextEncoder();
const MAX_MEM_OP = 4 * 1024 * 1024;
const MAX_CSTR_LEN = 65_536;

function readCStringBytes(emu: any, addr: number): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < MAX_CSTR_LEN; i++) {
    const b = (emu.mem_read(addr + i, 1) as Uint8Array)[0]!;
    if (b === 0) return new Uint8Array(out);
    out.push(b);
  }
  throw new Error(`String exceeded maximum length (${MAX_CSTR_LEN} bytes) without null terminator`);
}

export const LIBC_FUNCTIONS = [
  "printf",
  "sprintf",
  "snprintf",
  "scanf",
  "puts",
  "putchar",
  "getchar",
  "malloc",
  "calloc",
  "realloc",
  "free",
  "memcpy",
  "memmove",
  "memset",
  "memcmp",
  "strlen",
  "strcmp",
  "strncmp",
  "strcpy",
  "strncpy",
  "strcat",
  "strchr",
  "atoi",
  "atol",
  "abs",
  "labs",
  "exit",
  "sqrt",
  "pow",
  "sin",
  "cos",
  "tan",
  "fabs",
  "floor",
  "ceil",
  "log",
  "exp",
] as const;

export type LibcFunctionName = (typeof LIBC_FUNCTIONS)[number];

export function getLibcStubAddress(index: number): number {
  return LIBC_STUB_ADDR + index * LIBC_STUB_STRIDE;
}

export function getLibcStubEndAddress(): number {
  return LIBC_STUB_ADDR + LIBC_FUNCTIONS.length * LIBC_STUB_STRIDE;
}

/**
 * Generates NASM prelude definitions binding supported `extern` / `CEXTERN`
 * C standard library symbols to their emulated stub addresses.
 */
export function generateLibcPrelude(): string {
  const lines: string[] = [];
  for (let i = 0; i < LIBC_FUNCTIONS.length; i++) {
    const name = LIBC_FUNCTIONS[i]!;
    const addr = getLibcStubAddress(i);
    lines.push(`%define __WEBSASM_LIBC_${name} 0x${addr.toString(16)}`);
  }

  lines.push(
    "[warning -pp-macro-redef-multi]",
    "%imacro extern 1-*",
    "  %rep %0",
    "    %ifdef __WEBSASM_LIBC_%1",
    "      %ifndef __WEBSASM_EXTERN_DONE_%1",
    "        %define __WEBSASM_EXTERN_DONE_%1",
    "        %ifidni %1, abs",
    "          %define abs __WEBSASM_LIBC_abs",
    "        %elifidni %1, fabs",
    "          %define fabs __WEBSASM_LIBC_fabs",
    "        %else",
    "          %1 equ __WEBSASM_LIBC_%1",
    "        %endif",
    "      %endif",
    "    %else",
    "      %error Linker error: unsupported extern symbol %1",
    "    %endif",
    "    %rotate 1",
    "  %endrep",
    "%endmacro",
    "[warning +pp-macro-redef-multi]"
  );

  return lines.join("\n");
}

/**
 * Writes `int 0x82; ret` trampolines into every libc stub slot.
 */
export function installLibcStubs(emu: any): void {
  const stub = new Uint8Array([0xcd, WEBSASM_INT_LIBC, 0xc3]);
  for (let i = 0; i < LIBC_FUNCTIONS.length; i++) {
    emu.mem_write(getLibcStubAddress(i), stub);
  }
}

/**
 * Simple 16-byte aligned heap allocator over [HEAP_ADDR, HEAP_ADDR + HEAP_SIZE).
 */
export class HeapAllocator {
  private nextAddr = HEAP_ADDR;
  private readonly limit = HEAP_ADDR + HEAP_SIZE;
  private allocated = new Map<number, number>();
  private freeList: Array<{ ptr: number; size: number }> = [];

  reset(): void {
    this.nextAddr = HEAP_ADDR;
    this.allocated.clear();
    this.freeList = [];
  }

  malloc(requestedSize: number): number {
    if (
      !Number.isFinite(requestedSize) ||
      requestedSize < 0 ||
      requestedSize > HEAP_SIZE
    ) {
      return 0;
    }
    const size = Math.max(16, Math.ceil(Math.max(1, requestedSize) / 16) * 16);
    if (size > HEAP_SIZE) return 0;
    for (let i = 0; i < this.freeList.length; i++) {
      const block = this.freeList[i]!;
      if (block.size >= size) {
        this.freeList.splice(i, 1);
        this.allocated.set(block.ptr, block.size);
        return block.ptr;
      }
    }
    if (this.nextAddr + size > this.limit) {
      return 0;
    }
    const ptr = this.nextAddr;
    this.nextAddr += size;
    this.allocated.set(ptr, size);
    return ptr;
  }

  free(ptr: number): void {
    if (ptr === 0) return;
    const size = this.allocated.get(ptr);
    if (size === undefined) return;
    this.allocated.delete(ptr);
    this.freeList.push({ ptr, size });
  }

  getBlockSize(ptr: number): number | undefined {
    return this.allocated.get(ptr);
  }
}

class AbiArgs {
  private readonly uc: any;
  private readonly emu: any;
  private readonly arch: ArchMode;
  private intIdx = 0;
  private xmmIdx = 0;
  private stackOffset: number;

  constructor(uc: any, emu: any, arch: ArchMode) {
    this.uc = uc;
    this.emu = emu;
    this.arch = arch;
    this.stackOffset = arch === "x86" ? 4 : 8;
  }

  private getSp(): number {
    return this.arch === "x86"
      ? this.emu.reg_read_i32(this.uc.X86_REG_ESP) >>> 0
      : Number(this.emu.reg_read_i64(this.uc.X86_REG_RSP));
  }

  private readStackU32(): number {
    const bytes = this.emu.mem_read(this.getSp() + this.stackOffset, 4) as Uint8Array;
    this.stackOffset += 4;
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  }

  private readStackU64(): bigint {
    const bytes = this.emu.mem_read(this.getSp() + this.stackOffset, 8) as Uint8Array;
    this.stackOffset += 8;
    return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
  }

  private readStackF64(): number {
    const bytes = this.emu.mem_read(this.getSp() + this.stackOffset, 8) as Uint8Array;
    this.stackOffset += 8;
    return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);
  }

  readInt(): bigint {
    if (this.arch === "x86") {
      return BigInt(this.readStackU32());
    }
    const regs = [
      this.uc.X86_REG_RDI,
      this.uc.X86_REG_RSI,
      this.uc.X86_REG_RDX,
      this.uc.X86_REG_RCX,
      this.uc.X86_REG_R8,
      this.uc.X86_REG_R9,
    ];
    if (this.intIdx < regs.length) {
      const val = BigInt(this.emu.reg_read_i64(regs[this.intIdx]!));
      this.intIdx++;
      return BigInt.asUintN(64, val);
    }
    return this.readStackU64();
  }

  readInt64(): bigint {
    if (this.arch === "x86") {
      return this.readStackU64();
    }
    return this.readInt();
  }

  readPtr(): number {
    const raw = this.readInt();
    return this.arch === "x86"
      ? Number(BigInt.asUintN(32, raw))
      : Number(raw);
  }

  readDouble(): number {
    if (this.arch === "x86") {
      return this.readStackF64();
    }
    const xmms = [
      this.uc.X86_REG_XMM0,
      this.uc.X86_REG_XMM1,
      this.uc.X86_REG_XMM2,
      this.uc.X86_REG_XMM3,
      this.uc.X86_REG_XMM4,
      this.uc.X86_REG_XMM5,
      this.uc.X86_REG_XMM6,
      this.uc.X86_REG_XMM7,
    ];
    if (this.xmmIdx < xmms.length) {
      const bytes = this.emu.reg_read(xmms[this.xmmIdx]!, 16) as Uint8Array;
      this.xmmIdx++;
      return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);
    }
    return this.readStackF64();
  }
}

export interface LibcRuntimeContext {
  onStdout: (text: string) => void;
  stdin: StdinBuffer;
  heap: HeapAllocator;
  onExit: (exitCode: number) => void;
  encodeFloat80: (value: number) => Uint8Array;
}

function writeIntReturn(uc: any, emu: any, arch: ArchMode, value: bigint): void {
  if (arch === "x86") {
    emu.reg_write_i32(uc.X86_REG_EAX, Number(BigInt.asIntN(32, value)));
  } else {
    emu.reg_write_i64(uc.X86_REG_RAX, BigInt.asIntN(64, value));
  }
}

function writeDoubleReturn(
  uc: any,
  emu: any,
  arch: ArchMode,
  value: number,
  encodeFloat80: (v: number) => Uint8Array
): void {
  if (arch === "x86") {
    // cdecl returns doubles by pushing onto the x87 FPU stack (ST0)
    const fpswB = emu.reg_read(uc.X86_REG_FPSW, 2) as Uint8Array;
    const fpsw = fpswB[0]! | (fpswB[1]! << 8);
    const top = (fpsw >> 11) & 7;
    const newTop = (top - 1) & 7;
    const newFpsw = (fpsw & ~(7 << 11)) | (newTop << 11);
    emu.reg_write(
      uc.X86_REG_FPSW,
      new Uint8Array([newFpsw & 0xff, (newFpsw >> 8) & 0xff])
    );

    const fptagB = emu.reg_read(uc.X86_REG_FPTAG, 2) as Uint8Array;
    const fptag = fptagB[0]! | (fptagB[1]! << 8);
    const newFptag = fptag & ~(3 << (newTop * 2));
    emu.reg_write(
      uc.X86_REG_FPTAG,
      new Uint8Array([newFptag & 0xff, (newFptag >> 8) & 0xff])
    );

    emu.reg_write(uc.X86_REG_ST0, encodeFloat80(value));
  } else {
    const buf = new Uint8Array(16);
    new DataView(buf.buffer).setFloat64(0, value, true);
    emu.reg_write(uc.X86_REG_XMM0, buf);
  }
}

function padField(
  str: string,
  width: number,
  leftAlign: boolean,
  zeroPad: boolean,
  prefix = ""
): string {
  const full = prefix + str;
  if (full.length >= width) return full;
  const padLen = width - full.length;
  if (leftAlign) return full + " ".repeat(padLen);
  if (zeroPad) return prefix + "0".repeat(padLen) + str;
  return " ".repeat(padLen) + full;
}

/**
 * Formats a C `printf` format string pulling arguments via `AbiArgs`.
 */
function formatPrintf(
  fmt: string,
  args: AbiArgs,
  emu: any,
  arch: ArchMode
): string {
  let out = "";
  let i = 0;

  while (i < fmt.length) {
    if (fmt[i] !== "%") {
      out += fmt[i++];
      continue;
    }
    i++; // skip '%'
    if (i >= fmt.length) break;
    if (fmt[i] === "%") {
      out += "%";
      i++;
      continue;
    }

    // Flags
    let leftAlign = false;
    let plusSign = false;
    let spaceSign = false;
    let zeroPad = false;
    let altForm = false;
    while (i < fmt.length && "-+ 0#".includes(fmt[i]!)) {
      const fl = fmt[i++];
      if (fl === "-") leftAlign = true;
      else if (fl === "+") plusSign = true;
      else if (fl === " ") spaceSign = true;
      else if (fl === "0") zeroPad = true;
      else if (fl === "#") altForm = true;
    }

    // Width
    let width = 0;
    if (fmt[i] === "*") {
      width = Number(BigInt.asIntN(32, args.readInt()));
      if (width < 0) {
        leftAlign = true;
        width = -width;
      }
      i++;
    } else {
      while (i < fmt.length && /\d/.test(fmt[i]!)) {
        width = width * 10 + (fmt.charCodeAt(i++) - 48);
      }
    }

    // Precision
    let precision: number | null = null;
    if (fmt[i] === ".") {
      i++;
      precision = 0;
      if (fmt[i] === "*") {
        precision = Math.max(0, Number(BigInt.asIntN(32, args.readInt())));
        i++;
      } else {
        while (i < fmt.length && /\d/.test(fmt[i]!)) {
          precision = precision * 10 + (fmt.charCodeAt(i++) - 48);
        }
      }
    }

    // Length modifier
    let lengthMod = "";
    if (fmt.startsWith("ll", i) || fmt.startsWith("hh", i)) {
      lengthMod = fmt.slice(i, i + 2);
      i += 2;
    } else if (i < fmt.length && "hlzjt".includes(fmt[i]!)) {
      lengthMod = fmt[i++]!;
    }

    const spec = fmt[i++] ?? "";
    const isLong64 =
      lengthMod === "ll" ||
      (arch === "x64" && (lengthMod === "l" || lengthMod === "z" || lengthMod === "j" || lengthMod === "t"));

    const readSigned = (): bigint => {
      if (isLong64) return BigInt.asIntN(64, args.readInt64());
      const v = args.readInt();
      if (lengthMod === "hh") return BigInt.asIntN(8, v);
      if (lengthMod === "h") return BigInt.asIntN(16, v);
      return BigInt.asIntN(32, v);
    };

    const readUnsigned = (): bigint => {
      if (isLong64) return BigInt.asUintN(64, args.readInt64());
      const v = args.readInt();
      if (lengthMod === "hh") return BigInt.asUintN(8, v);
      if (lengthMod === "h") return BigInt.asUintN(16, v);
      return BigInt.asUintN(32, v);
    };

    switch (spec) {
      case "d":
      case "i": {
        const val = readSigned();
        const neg = val < 0n;
        const prefix = neg ? "-" : plusSign ? "+" : spaceSign ? " " : "";
        let digits = (neg ? -val : val).toString(10);
        if (precision !== null) {
          digits = digits.padStart(precision, "0");
          zeroPad = false;
        }
        out += padField(digits, width, leftAlign, zeroPad, prefix);
        break;
      }
      case "u": {
        const val = readUnsigned();
        let digits = val.toString(10);
        if (precision !== null) {
          digits = digits.padStart(precision, "0");
          zeroPad = false;
        }
        out += padField(digits, width, leftAlign, zeroPad);
        break;
      }
      case "x":
      case "X": {
        const val = readUnsigned();
        let digits = val.toString(16);
        if (spec === "X") digits = digits.toUpperCase();
        const prefix = altForm && val !== 0n ? (spec === "X" ? "0X" : "0x") : "";
        if (precision !== null) {
          digits = digits.padStart(precision, "0");
          zeroPad = false;
        }
        out += padField(digits, width, leftAlign, zeroPad, prefix);
        break;
      }
      case "o": {
        const val = readUnsigned();
        let digits = val.toString(8);
        const prefix = altForm && val !== 0n ? "0" : "";
        if (precision !== null) {
          digits = digits.padStart(precision, "0");
          zeroPad = false;
        }
        out += padField(digits, width, leftAlign, zeroPad, prefix);
        break;
      }
      case "p": {
        const ptr = args.readPtr();
        const str = ptr === 0 ? "(nil)" : `0x${ptr.toString(16)}`;
        out += padField(str, width, leftAlign, false);
        break;
      }
      case "c": {
        const ch = String.fromCharCode(Number(args.readInt() & 0xffn));
        out += padField(ch, width, leftAlign, false);
        break;
      }
      case "s": {
        const ptr = args.readPtr();
        let str = ptr === 0 ? "(null)" : readNullTerminatedString(emu, ptr);
        if (precision !== null && str.length > precision) {
          str = str.slice(0, precision);
        }
        out += padField(str, width, leftAlign, false);
        break;
      }
      case "f":
      case "F":
      case "e":
      case "E":
      case "g":
      case "G": {
        const val = args.readDouble();
        const prec = precision ?? 6;
        const neg = val < 0 || Object.is(val, -0);
        const absVal = Math.abs(val);
        let prefix = neg ? "-" : plusSign ? "+" : spaceSign ? " " : "";
        let body: string;
        if (!Number.isFinite(val)) {
          body = Number.isNaN(val) ? "nan" : "inf";
          if (spec === "F" || spec === "E" || spec === "G") body = body.toUpperCase();
          if (Number.isNaN(val)) prefix = "";
        } else if (spec === "f" || spec === "F") {
          body = absVal.toFixed(prec);
        } else if (spec === "e" || spec === "E") {
          body = absVal
            .toExponential(prec)
            .replace(/e([+-])(\d)$/, "e$10$2");
          if (spec === "E") body = body.toUpperCase();
        } else {
          body = Number(absVal.toPrecision(Math.max(1, prec))).toString();
          if (spec === "G") body = body.toUpperCase();
        }
        out += padField(body, width, leftAlign, zeroPad, prefix);
        break;
      }
      default:
        out += "%" + spec;
        break;
    }
  }

  return out;
}

function writeCString(emu: any, destPtr: number, str: string, maxBytes?: number): void {
  const encoded = textEncoder.encode(str);
  let slice = encoded;
  if (maxBytes !== undefined) {
    if (maxBytes <= 0) return;
    slice = encoded.subarray(0, maxBytes - 1);
  }
  const buf = new Uint8Array(slice.length + 1);
  buf.set(slice, 0);
  buf[slice.length] = 0;
  emu.mem_write(destPtr, buf);
}

/**
 * Executes C `scanf(fmt, ...)` reading from `StdinBuffer` and writing to pointer args.
 */
function executeScanf(
  fmt: string,
  args: AbiArgs,
  emu: any,
  arch: ArchMode,
  stdin: StdinBuffer
): number {
  let matched = 0;
  let i = 0;

  const peekRemaining = () => stdin.remaining();
  const skipWs = () => {
    while (peekRemaining().length > 0 && /\s/.test(peekRemaining()[0]!)) {
      stdin.readChar();
    }
  };

  while (i < fmt.length) {
    if (/\s/.test(fmt[i]!)) {
      while (i < fmt.length && /\s/.test(fmt[i]!)) i++;
      skipWs();
      continue;
    }
    if (fmt[i] !== "%") {
      if (peekRemaining().length === 0) return matched === 0 ? -1 : matched;
      const ch = stdin.readChar();
      if (ch !== fmt.charCodeAt(i)) return matched;
      i++;
      continue;
    }
    i++; // skip '%'
    if (fmt[i] === "%") {
      if (peekRemaining().length === 0) return matched === 0 ? -1 : matched;
      if (stdin.readChar() !== 37) return matched;
      i++;
      continue;
    }

    let suppress = false;
    if (fmt[i] === "*") {
      suppress = true;
      i++;
    }
    let width = 0;
    while (i < fmt.length && /\d/.test(fmt[i]!)) {
      width = width * 10 + (fmt.charCodeAt(i++) - 48);
    }
    let lengthMod = "";
    if (fmt.startsWith("ll", i) || fmt.startsWith("hh", i)) {
      lengthMod = fmt.slice(i, i + 2);
      i += 2;
    } else if (i < fmt.length && "hl".includes(fmt[i]!)) {
      lengthMod = fmt[i++]!;
    }
    const spec = fmt[i++] ?? "";
    const isLong64 =
      lengthMod === "ll" || (arch === "x64" && lengthMod === "l");

    if (spec === "c") {
      const count = width > 0 ? width : 1;
      if (peekRemaining().length < count) return matched === 0 ? -1 : matched;
      const bytes = new Uint8Array(count);
      for (let k = 0; k < count; k++) bytes[k] = stdin.readChar();
      if (!suppress) {
        const ptr = args.readPtr();
        emu.mem_write(ptr, bytes);
        matched++;
      }
      continue;
    }

    skipWs();
    if (peekRemaining().length === 0) {
      return matched === 0 ? -1 : matched;
    }

    if (spec === "s") {
      const maxLen = width > 0 ? width : Infinity;
      let token = "";
      while (
        token.length < maxLen &&
        peekRemaining().length > 0 &&
        !/\s/.test(peekRemaining()[0]!)
      ) {
        token += String.fromCharCode(stdin.readChar());
      }
      if (!token) return matched;
      if (!suppress) {
        const ptr = args.readPtr();
        writeCString(emu, ptr, token);
        matched++;
      }
      continue;
    }

    if (spec === "d" || spec === "i" || spec === "u" || spec === "x" || spec === "X") {
      const rem = peekRemaining();
      const pattern =
        spec === "x" || spec === "X"
          ? /^[+-]?(?:0[xX])?[0-9a-fA-F]+/
          : spec === "i"
            ? /^[+-]?(?:0[xX][0-9a-fA-F]+|0[0-7]*|\d+)/
            : /^[+-]?\d+/;
      const bounded = width > 0 ? rem.slice(0, width) : rem;
      const m = bounded.match(pattern);
      if (!m) return matched;
      const rawStr = m[0]!;
      for (let k = 0; k < rawStr.length; k++) stdin.readChar();

      let parsed: bigint;
      if (spec === "x" || spec === "X") {
        const neg = rawStr.startsWith("-");
        const clean = rawStr.replace(/^[+-]?/, "").replace(/^0[xX]/, "");
        parsed = BigInt("0x" + clean);
        if (neg) parsed = -parsed;
      } else if (spec === "i" && /^[+-]?0[0-7]+$/.test(rawStr)) {
        const neg = rawStr.startsWith("-");
        parsed = BigInt("0o" + rawStr.replace(/^[+-]/, ""));
        if (neg) parsed = -parsed;
      } else {
        parsed = BigInt(rawStr);
      }

      if (!suppress) {
        const ptr = args.readPtr();
        const byteWidth =
          isLong64 ? 8 : lengthMod === "h" ? 2 : lengthMod === "hh" ? 1 : 4;
        const buf = new Uint8Array(byteWidth);
        const dv = new DataView(buf.buffer);
        if (byteWidth === 1) dv.setUint8(0, Number(BigInt.asUintN(8, parsed)));
        else if (byteWidth === 2) dv.setUint16(0, Number(BigInt.asUintN(16, parsed)), true);
        else if (byteWidth === 4) dv.setUint32(0, Number(BigInt.asUintN(32, parsed)), true);
        else dv.setBigUint64(0, BigInt.asUintN(64, parsed), true);
        emu.mem_write(ptr, buf);
        matched++;
      }
      continue;
    }

    if (spec === "f" || spec === "e" || spec === "g") {
      const rem = peekRemaining();
      const bounded = width > 0 ? rem.slice(0, width) : rem;
      const m = bounded.match(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (!m) return matched;
      const rawStr = m[0]!;
      for (let k = 0; k < rawStr.length; k++) stdin.readChar();
      const num = Number(rawStr);

      if (!suppress) {
        const ptr = args.readPtr();
        const isDouble = lengthMod === "l" || lengthMod === "ll";
        const buf = new Uint8Array(isDouble ? 8 : 4);
        const dv = new DataView(buf.buffer);
        if (isDouble) dv.setFloat64(0, num, true);
        else dv.setFloat32(0, num, true);
        emu.mem_write(ptr, buf);
        matched++;
      }
      continue;
    }
  }

  return matched;
}

/**
 * Executes a trapped C standard library call inside Unicorn's `HOOK_INTR`.
 */
export function handleLibcCall(
  uc: any,
  emu: any,
  arch: ArchMode,
  fnIndex: number,
  ctx: LibcRuntimeContext
): void {
  const name = LIBC_FUNCTIONS[fnIndex];
  if (!name) {
    throw new Error(`Unknown libc stub index: ${fnIndex}`);
  }

  const args = new AbiArgs(uc, emu, arch);

  switch (name) {
    case "printf": {
      const fmtPtr = args.readPtr();
      const fmt = readNullTerminatedString(emu, fmtPtr);
      const rendered = formatPrintf(fmt, args, emu, arch);
      ctx.onStdout(rendered);
      writeIntReturn(uc, emu, arch, BigInt(rendered.length));
      return;
    }

    case "sprintf": {
      const destPtr = args.readPtr();
      const fmtPtr = args.readPtr();
      const fmt = readNullTerminatedString(emu, fmtPtr);
      const rendered = formatPrintf(fmt, args, emu, arch);
      writeCString(emu, destPtr, rendered);
      writeIntReturn(uc, emu, arch, BigInt(rendered.length));
      return;
    }

    case "snprintf": {
      const destPtr = args.readPtr();
      const maxSize = Number(args.readInt());
      const fmtPtr = args.readPtr();
      const fmt = readNullTerminatedString(emu, fmtPtr);
      const rendered = formatPrintf(fmt, args, emu, arch);
      writeCString(emu, destPtr, rendered, maxSize);
      writeIntReturn(uc, emu, arch, BigInt(rendered.length));
      return;
    }

    case "scanf": {
      const fmtPtr = args.readPtr();
      const fmt = readNullTerminatedString(emu, fmtPtr);
      const count = executeScanf(fmt, args, emu, arch, ctx.stdin);
      writeIntReturn(uc, emu, arch, BigInt(count));
      return;
    }

    case "puts": {
      const strPtr = args.readPtr();
      const str = readNullTerminatedString(emu, strPtr);
      ctx.onStdout(str + "\n");
      writeIntReturn(uc, emu, arch, BigInt(str.length + 1));
      return;
    }

    case "putchar": {
      const ch = Number(args.readInt() & 0xffn);
      ctx.onStdout(String.fromCharCode(ch));
      writeIntReturn(uc, emu, arch, BigInt(ch));
      return;
    }

    case "getchar": {
      if (ctx.stdin.remaining().length === 0) {
        writeIntReturn(uc, emu, arch, -1n);
      } else {
        writeIntReturn(uc, emu, arch, BigInt(ctx.stdin.readChar()));
      }
      return;
    }

    case "malloc": {
      const size = Number(args.readInt());
      const ptr = ctx.heap.malloc(size);
      writeIntReturn(uc, emu, arch, BigInt(ptr));
      return;
    }

    case "calloc": {
      const count = Number(args.readInt());
      const elemSize = Number(args.readInt());
      const total = count * elemSize;
      if (
        !Number.isFinite(total) ||
        count < 0 ||
        elemSize < 0 ||
        total > HEAP_SIZE
      ) {
        writeIntReturn(uc, emu, arch, 0n);
        return;
      }
      const ptr = ctx.heap.malloc(total);
      if (ptr !== 0 && total > 0) {
        emu.mem_write(ptr, new Uint8Array(total));
      }
      writeIntReturn(uc, emu, arch, BigInt(ptr));
      return;
    }

    case "realloc": {
      const oldPtr = args.readPtr();
      const newSize = Number(args.readInt());
      if (oldPtr === 0) {
        writeIntReturn(uc, emu, arch, BigInt(ctx.heap.malloc(newSize)));
        return;
      }
      if (newSize <= 0) {
        ctx.heap.free(oldPtr);
        writeIntReturn(uc, emu, arch, 0n);
        return;
      }
      const oldSize = ctx.heap.getBlockSize(oldPtr) ?? 0;
      const newPtr = ctx.heap.malloc(newSize);
      if (newPtr !== 0 && oldSize > 0) {
        const copyLen = Math.min(oldSize, newSize);
        const bytes = emu.mem_read(oldPtr, copyLen) as Uint8Array;
        emu.mem_write(newPtr, bytes);
        ctx.heap.free(oldPtr);
      }
      writeIntReturn(uc, emu, arch, BigInt(newPtr));
      return;
    }

    case "free": {
      const ptr = args.readPtr();
      ctx.heap.free(ptr);
      return;
    }

    case "memcpy":
    case "memmove": {
      const dest = args.readPtr();
      const src = args.readPtr();
      const n = Number(args.readInt());
      if (!Number.isFinite(n) || n < 0 || n > MAX_MEM_OP) {
        throw new Error(`${name}: invalid length ${n}`);
      }
      if (n > 0) {
        const bytes = new Uint8Array(emu.mem_read(src, n) as Uint8Array);
        emu.mem_write(dest, bytes);
      }
      writeIntReturn(uc, emu, arch, BigInt(dest));
      return;
    }

    case "memset": {
      const dest = args.readPtr();
      const val = Number(args.readInt() & 0xffn);
      const n = Number(args.readInt());
      if (!Number.isFinite(n) || n < 0 || n > MAX_MEM_OP) {
        throw new Error(`memset: invalid length ${n}`);
      }
      if (n > 0) {
        const buf = new Uint8Array(n);
        buf.fill(val);
        emu.mem_write(dest, buf);
      }
      writeIntReturn(uc, emu, arch, BigInt(dest));
      return;
    }

    case "memcmp": {
      const aPtr = args.readPtr();
      const bPtr = args.readPtr();
      const n = Number(args.readInt());
      if (!Number.isFinite(n) || n < 0 || n > MAX_MEM_OP) {
        throw new Error(`memcmp: invalid length ${n}`);
      }
      const a = n > 0 ? (emu.mem_read(aPtr, n) as Uint8Array) : new Uint8Array(0);
      const b = n > 0 ? (emu.mem_read(bPtr, n) as Uint8Array) : new Uint8Array(0);
      let diff = 0;
      for (let i = 0; i < n; i++) {
        if (a[i] !== b[i]) {
          diff = a[i]! - b[i]!;
          break;
        }
      }
      writeIntReturn(uc, emu, arch, BigInt(diff));
      return;
    }

    case "strlen": {
      const ptr = args.readPtr();
      const bytes = readCStringBytes(emu, ptr);
      writeIntReturn(uc, emu, arch, BigInt(bytes.length));
      return;
    }

    case "strcmp": {
      const a = readCStringBytes(emu, args.readPtr());
      const b = readCStringBytes(emu, args.readPtr());
      const len = Math.max(a.length, b.length);
      let diff = 0;
      for (let i = 0; i < len; i++) {
        const av = a[i] ?? 0;
        const bv = b[i] ?? 0;
        if (av !== bv) {
          diff = av - bv;
          break;
        }
      }
      writeIntReturn(uc, emu, arch, BigInt(diff));
      return;
    }

    case "strncmp": {
      const a = readCStringBytes(emu, args.readPtr());
      const b = readCStringBytes(emu, args.readPtr());
      const n = Number(args.readInt());
      if (!Number.isFinite(n) || n < 0 || n > MAX_MEM_OP) {
        throw new Error(`strncmp: invalid length ${n}`);
      }
      let diff = 0;
      for (let i = 0; i < n; i++) {
        const av = a[i] ?? 0;
        const bv = b[i] ?? 0;
        if (av !== bv) {
          diff = av - bv;
          break;
        }
        if (av === 0) break;
      }
      writeIntReturn(uc, emu, arch, BigInt(diff));
      return;
    }

    case "strcpy": {
      const dest = args.readPtr();
      const srcBytes = readCStringBytes(emu, args.readPtr());
      const out = new Uint8Array(srcBytes.length + 1);
      out.set(srcBytes, 0);
      emu.mem_write(dest, out);
      writeIntReturn(uc, emu, arch, BigInt(dest));
      return;
    }

    case "strncpy": {
      const dest = args.readPtr();
      const src = readCStringBytes(emu, args.readPtr());
      const n = Number(args.readInt());
      if (!Number.isFinite(n) || n < 0 || n > MAX_MEM_OP) {
        throw new Error(`strncpy: invalid length ${n}`);
      }
      const buf = new Uint8Array(Math.max(0, n));
      buf.set(src.subarray(0, n), 0);
      if (n > 0) emu.mem_write(dest, buf);
      writeIntReturn(uc, emu, arch, BigInt(dest));
      return;
    }

    case "strcat": {
      const dest = args.readPtr();
      const destBytes = readCStringBytes(emu, dest);
      const srcBytes = readCStringBytes(emu, args.readPtr());
      const out = new Uint8Array(destBytes.length + srcBytes.length + 1);
      out.set(destBytes, 0);
      out.set(srcBytes, destBytes.length);
      emu.mem_write(dest, out);
      writeIntReturn(uc, emu, arch, BigInt(dest));
      return;
    }

    case "strchr": {
      const ptr = args.readPtr();
      const target = Number(args.readInt() & 0xffn);
      const strBytes = readCStringBytes(emu, ptr);
      if (target === 0) {
        writeIntReturn(uc, emu, arch, BigInt(ptr + strBytes.length));
        return;
      }
      const idx = strBytes.indexOf(target);
      writeIntReturn(uc, emu, arch, idx === -1 ? 0n : BigInt(ptr + idx));
      return;
    }

    case "atoi":
    case "atol": {
      const str = readNullTerminatedString(emu, args.readPtr()).trim();
      const m = str.match(/^[+-]?\d+/);
      const val = m ? BigInt(m[0]!) : 0n;
      writeIntReturn(uc, emu, arch, val);
      return;
    }

    case "abs":
    case "labs": {
      const bits = name === "labs" && arch === "x64" ? 64 : 32;
      const v = BigInt.asIntN(bits, args.readInt());
      writeIntReturn(uc, emu, arch, v < 0n ? -v : v);
      return;
    }

    case "exit": {
      const code = Number(BigInt.asIntN(32, args.readInt()));
      ctx.onExit(code);
      return;
    }

    case "sqrt": {
      writeDoubleReturn(uc, emu, arch, Math.sqrt(args.readDouble()), ctx.encodeFloat80);
      return;
    }
    case "pow": {
      const a = args.readDouble();
      const b = args.readDouble();
      writeDoubleReturn(uc, emu, arch, Math.pow(a, b), ctx.encodeFloat80);
      return;
    }
    case "sin": {
      writeDoubleReturn(uc, emu, arch, Math.sin(args.readDouble()), ctx.encodeFloat80);
      return;
    }
    case "cos": {
      writeDoubleReturn(uc, emu, arch, Math.cos(args.readDouble()), ctx.encodeFloat80);
      return;
    }
    case "tan": {
      writeDoubleReturn(uc, emu, arch, Math.tan(args.readDouble()), ctx.encodeFloat80);
      return;
    }
    case "fabs": {
      writeDoubleReturn(uc, emu, arch, Math.abs(args.readDouble()), ctx.encodeFloat80);
      return;
    }
    case "floor": {
      writeDoubleReturn(uc, emu, arch, Math.floor(args.readDouble()), ctx.encodeFloat80);
      return;
    }
    case "ceil": {
      writeDoubleReturn(uc, emu, arch, Math.ceil(args.readDouble()), ctx.encodeFloat80);
      return;
    }
    case "log": {
      writeDoubleReturn(uc, emu, arch, Math.log(args.readDouble()), ctx.encodeFloat80);
      return;
    }
    case "exp": {
      writeDoubleReturn(uc, emu, arch, Math.exp(args.readDouble()), ctx.encodeFloat80);
      return;
    }
  }
}
