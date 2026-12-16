import MUnicorn from "@alexaltea/unicorn-js";
import {
  CODE_ADDR,
  EXIT_SENTINEL_ADDR,
  HEAP_ADDR,
  HEAP_SIZE,
  LIBC_STUB_ADDR,
  LIBC_STUB_STRIDE,
  MEM_SIZE,
  RUN_INSTRUCTION_LIMIT,
  STACK_ADDR,
  STACK_GUARD_BYTES,
  STEP_LINE_INSTRUCTION_LIMIT,
  wasmAssetUrl,
  WEBSASM_INT_EXIT,
  WEBSASM_INT_LIBC,
  type ArchMode,
  type FpuRegisterEntry,
  type FpuState,
  type XmmRegisterEntry,
} from "./constants";
import {
  CpuFault,
  parseUnicornError,
  type CpuFaultInfo,
} from "./diagnostics";
import { attachIoHook, StdinBuffer, WEBSASM_INT_IO } from "./io";
import {
  getLibcStubEndAddress,
  handleLibcCall,
  HeapAllocator,
  installLibcStubs,
} from "./libc";
import type { StackSlot } from "./memory";

/**
 * Decodes an 80-bit x87 extended-precision floating-point value (10 bytes,
 * little-endian: 64-bit significand with explicit integer bit, 15-bit biased
 * exponent with bias 16383, 1-bit sign) into a JS IEEE-754 double.
 */
export function decodeFloat80(bytes: Uint8Array): number {
  if (bytes.length < 10) return Number.NaN;
  const view = new DataView(bytes.buffer, bytes.byteOffset, 10);
  const mantissa = view.getBigUint64(0, true);
  const expSign = view.getUint16(8, true);
  const sign = (expSign & 0x8000) !== 0 ? -1 : 1;
  const exp = expSign & 0x7fff;

  if (exp === 0) {
    if (mantissa === 0n) return sign < 0 ? -0 : 0;
    // Subnormal: value = (-1)^s * mantissa * 2^(-16382 - 63)
    return sign * Number(mantissa) * Math.pow(2, -16445);
  }

  if (exp === 0x7fff) {
    // Infinity when fractional part is 0 (bit 63 may be 1); otherwise NaN
    const frac = mantissa & 0x7fffffffffffffffn;
    return frac === 0n ? sign * Infinity : Number.NaN;
  }

  const unbiased = exp - 16383;
  // Split 64-bit mantissa into high 32 and low 32 bits for full double precision
  const hi = Number((mantissa >> 32n) & 0xffffffffn);
  const lo = Number(mantissa & 0xffffffffn);
  const normalized = hi / 0x80000000 + lo / 0x8000000000000000;
  return sign * normalized * Math.pow(2, unbiased);
}

/**
 * Encodes a JS IEEE-754 double into an 80-bit x87 extended-precision float
 * (10 bytes, little-endian).
 */
export function encodeFloat80(value: number): Uint8Array {
  const out = new Uint8Array(10);
  const view = new DataView(out.buffer);
  const f64 = new ArrayBuffer(8);
  const f64View = new DataView(f64);
  f64View.setFloat64(0, value, true);
  const bits = f64View.getBigUint64(0, true);
  const sign = (bits >> 63n) & 1n;
  const exp64 = Number((bits >> 52n) & 0x7ffn);
  const frac64 = bits & 0xfffffffffffffn;

  if (exp64 === 0 && frac64 === 0n) {
    view.setBigUint64(0, 0n, true);
    view.setUint16(8, Number(sign) << 15, true);
    return out;
  }

  if (exp64 === 0x7ff) {
    const mant =
      frac64 === 0n
        ? 0x8000000000000000n
        : 0xc000000000000000n | (frac64 << 11n);
    view.setBigUint64(0, mant, true);
    view.setUint16(8, (Number(sign) << 15) | 0x7fff, true);
    return out;
  }

  let exp80: number;
  let mant80: bigint;
  if (exp64 === 0) {
    // Subnormal double -> normalize for 80-bit extended
    let f = frac64;
    let shift = 0;
    while ((f & 0x10000000000000n) === 0n) {
      f <<= 1n;
      shift++;
    }
    exp80 = 16383 - 1022 - shift;
    mant80 = f << 11n;
  } else {
    exp80 = exp64 - 1023 + 16383;
    mant80 = 0x8000000000000000n | (frac64 << 11n);
  }

  view.setBigUint64(0, mant80, true);
  view.setUint16(8, (Number(sign) << 15) | (exp80 & 0x7fff), true);
  return out;
}

function formatFloat(v: number): string {
  if (Number.isNaN(v)) return "NaN";
  if (v === Infinity) return "Infinity";
  if (v === -Infinity) return "-Infinity";
  if (Object.is(v, -0)) return "-0";
  return Number.isInteger(v) && Math.abs(v) < 1e15
    ? v.toString()
    : Number(v.toPrecision(7)).toString();
}

export function formatXmmBytes(name: string, bytes: Uint8Array): XmmRegisterEntry {
  const view = new DataView(bytes.buffer, bytes.byteOffset, 16);
  let hex = "0x";
  for (let i = 15; i >= 0; i--) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return {
    name,
    hex,
    f64: [
      formatFloat(view.getFloat64(0, true)),
      formatFloat(view.getFloat64(8, true)),
    ],
    f32: [
      formatFloat(view.getFloat32(0, true)),
      formatFloat(view.getFloat32(4, true)),
      formatFloat(view.getFloat32(8, true)),
      formatFloat(view.getFloat32(12, true)),
    ],
    i32: [
      view.getInt32(0, true),
      view.getInt32(4, true),
      view.getInt32(8, true),
      view.getInt32(12, true),
    ],
  };
}

export interface EmulatorLoadOptions {
  stdin?: string;
  onStdout?: (text: string) => void;
  entryAddr?: number;
  codeEndAddr?: number;
  instructionLimit?: number;
  requireRet?: boolean;
  arch?: ArchMode;
}

/**
 * Manages the Unicorn x86 / x86-64 emulator instance, virtual memory, and register reads.
 */
export class CpuEmulator {
  private uc: any = null;
  private emu: any = null;
  private arch: ArchMode = "x64";
  private entryAddr = CODE_ADDR;
  private codeEndAddr = CODE_ADDR;
  private initialRsp = 0;
  private instructionLimit = RUN_INSTRUCTION_LIMIT;
  private requireRet = true;
  private exitedCleanly = false;
  private executedTrailingHlt = false;
  private lastBlockStart = -1;
  private lastBlockEnd = -1;
  private memFault: { type: number; addr: number; size: number } | null = null;
  private trapFault: CpuFaultInfo | null = null;
  private stdin = new StdinBuffer();
  private heap = new HeapAllocator();
  private ioError: Error | null = null;

  isReady(): boolean {
    return this.emu !== null && this.uc !== null;
  }

  getArch(): ArchMode {
    return this.arch;
  }

  private wordSize(): number {
    return this.arch === "x86" ? 4 : 8;
  }

  private isInLibcStub(addr: number): boolean {
    return addr >= LIBC_STUB_ADDR && addr < getLibcStubEndAddress();
  }

  async load(
    bytes: Uint8Array,
    options: EmulatorLoadOptions = {}
  ): Promise<void> {
    if (!this.uc) {
      this.uc = await MUnicorn({
        locateFile: (file: string) => wasmAssetUrl(file),
      });
    }

    this.dispose();

    this.arch = options.arch ?? "x64";
    this.entryAddr = options.entryAddr ?? CODE_ADDR;
    this.codeEndAddr = options.codeEndAddr ?? CODE_ADDR + bytes.length;
    this.instructionLimit = options.instructionLimit ?? RUN_INSTRUCTION_LIMIT;
    this.requireRet = options.requireRet ?? true;
    this.exitedCleanly = false;
    this.executedTrailingHlt = false;
    this.lastBlockStart = -1;
    this.lastBlockEnd = -1;
    this.memFault = null;
    this.trapFault = null;
    this.ioError = null;
    this.stdin.reset(options.stdin ?? "");
    this.heap.reset();

    const ucMode = this.arch === "x86" ? this.uc.MODE_32 : this.uc.MODE_64;
    this.emu = new this.uc.Unicorn(this.uc.ARCH_X86, ucMode);
    this.emu.mem_map(CODE_ADDR, MEM_SIZE, this.uc.PROT_ALL);
    this.emu.mem_map(
      HEAP_ADDR,
      HEAP_SIZE,
      this.uc.PROT_READ | this.uc.PROT_WRITE
    );
    this.emu.mem_map(
      STACK_ADDR,
      MEM_SIZE,
      this.uc.PROT_READ | this.uc.PROT_WRITE
    );
    this.emu.mem_write(CODE_ADDR, bytes);
    installLibcStubs(this.emu);
    this.emu.mem_write(
      EXIT_SENTINEL_ADDR,
      new Uint8Array([0xcd, WEBSASM_INT_EXIT])
    );

    // Push `EXIT_SENTINEL_ADDR` (when requireRet) so `ret` in `CMAIN` cleanly
    // terminates execution, while falling off `codeEndAddr` is caught as a
    // missing `ret` diagnostic.
    const wordSize = this.wordSize();
    const stackTop = STACK_ADDR + MEM_SIZE - 0x1000;
    const initialRsp = stackTop - wordSize;
    this.initialRsp = initialRsp;
    const returnTarget = this.requireRet
      ? EXIT_SENTINEL_ADDR
      : this.codeEndAddr;
    const retAddrBuf = new Uint8Array(wordSize);
    const retView = new DataView(retAddrBuf.buffer);
    if (wordSize === 4) {
      retView.setUint32(0, returnTarget >>> 0, true);
    } else {
      retView.setBigUint64(0, BigInt(returnTarget), true);
    }
    this.emu.mem_write(initialRsp, retAddrBuf);

    if (this.arch === "x86") {
      this.emu.reg_write_i32(this.uc.X86_REG_ESP, initialRsp);
      this.emu.reg_write_i32(this.uc.X86_REG_EIP, this.entryAddr);
    } else {
      this.emu.reg_write_i64(this.uc.X86_REG_RSP, initialRsp);
      this.emu.reg_write_i64(this.uc.X86_REG_RIP, this.entryAddr);
    }

    attachIoHook(this.uc, this.emu, {
      onStdout: (text) => options.onStdout?.(text),
      stdin: this.stdin,
      arch: this.arch,
      onError: (err) => {
        this.ioError = err;
      },
    });

    this.emu.hook_add(
      this.uc.HOOK_BLOCK,
      (_h: unknown, addr: number | bigint, size: number | bigint) => {
        const a = Number(addr);
        this.lastBlockStart = a;
        this.lastBlockEnd = a + Number(size);
      }
    );

    this.emu.hook_add(
      this.uc.HOOK_MEM_UNMAPPED | this.uc.HOOK_MEM_PROT,
      (
        _h: unknown,
        type: number,
        addr: number | bigint,
        size: number | bigint
      ) => {
        this.memFault = {
          type: Number(type),
          addr: Number(addr),
          size: Number(size),
        };
        return false;
      }
    );

    this.emu.hook_add(this.uc.HOOK_INTR, (_h: unknown, intno: number) => {
      if (intno === WEBSASM_INT_IO) return;
      const rip = this.getRip();
      if (
        intno === WEBSASM_INT_LIBC &&
        rip >= LIBC_STUB_ADDR + 2 &&
        rip <= getLibcStubEndAddress()
      ) {
        const stubStart = rip - 2;
        if ((stubStart - LIBC_STUB_ADDR) % LIBC_STUB_STRIDE === 0) {
          const fnIndex = (stubStart - LIBC_STUB_ADDR) / LIBC_STUB_STRIDE;
          try {
            handleLibcCall(this.uc, this.emu, this.arch, fnIndex, {
              onStdout: (text) => options.onStdout?.(text),
              stdin: this.stdin,
              heap: this.heap,
              onExit: () => {
                this.exitedCleanly = true;
                this.emu.emu_stop();
              },
              encodeFloat80,
            });
          } catch (err: unknown) {
            const callerRet = this.safeReadWord(this.getRsp());
            const callerPc =
              callerRet !== null && callerRet > CODE_ADDR
                ? callerRet - 1
                : rip;
            const parsed = parseUnicornError(err);
            if (
              parsed.kind === "READ_UNMAPPED" ||
              parsed.kind === "WRITE_UNMAPPED" ||
              parsed.kind === "READ_PROT" ||
              parsed.kind === "WRITE_PROT"
            ) {
              this.trapFault = {
                kind: parsed.kind,
                pc: callerPc,
                arch: this.arch,
                detail: parsed.detail,
              };
            } else {
              this.trapFault = {
                kind: "IO_ERROR",
                pc: callerPc,
                arch: this.arch,
                detail: err instanceof Error ? err.message : String(err),
              };
            }
            this.emu.emu_stop();
          }
          return;
        }
      }
      if (
        this.requireRet &&
        intno === WEBSASM_INT_EXIT &&
        rip === EXIT_SENTINEL_ADDR + 2
      ) {
        this.exitedCleanly = true;
        this.emu.emu_stop();
        return;
      }
      this.trapFault =
        intno === 0
          ? { kind: "DIVIDE_ERROR", pc: rip }
          : {
              kind: "INTERRUPT",
              pc: this.trapInstructionAddr(rip),
              intno,
            };
      this.emu.emu_stop();
    });

    if (
      this.requireRet &&
      this.codeEndAddr > CODE_ADDR &&
      this.readByte(this.codeEndAddr - 1) === 0xf4
    ) {
      const hltAddr = this.codeEndAddr - 1;
      this.emu.hook_add(
        this.uc.HOOK_CODE,
        () => {
          this.executedTrailingHlt = true;
        },
        {},
        hltAddr,
        hltAddr
      );
    }

    try {
      this.emu.hook_add(
        this.uc.HOOK_INSN,
        () => {
          this.trapFault = { kind: "SYSCALL", pc: this.getRip() };
          this.emu.emu_stop();
        },
        {},
        1,
        0,
        this.uc.X86_INS_SYSCALL
      );
    } catch {
      // Ignore if HOOK_INSN for SYSCALL is unavailable
    }
  }

  getRip(): number {
    if (!this.isReady()) return CODE_ADDR;
    return this.arch === "x86"
      ? this.emu.reg_read_i32(this.uc.X86_REG_EIP) >>> 0
      : Number(this.emu.reg_read_i64(this.uc.X86_REG_RIP));
  }

  getRsp(): number {
    if (!this.isReady()) return STACK_ADDR + MEM_SIZE - 0x1000;
    return this.arch === "x86"
      ? this.emu.reg_read_i32(this.uc.X86_REG_ESP) >>> 0
      : Number(this.emu.reg_read_i64(this.uc.X86_REG_RSP));
  }

  private readWord(addr: number): number {
    const size = this.wordSize();
    const bytes = this.emu.mem_read(addr, size) as Uint8Array;
    const view = new DataView(bytes.buffer, bytes.byteOffset, size);
    return size === 4
      ? view.getUint32(0, true)
      : Number(view.getBigUint64(0, true));
  }

  private readByte(addr: number): number | null {
    try {
      const bytes = this.emu.mem_read(addr, 1) as Uint8Array;
      return bytes[0] ?? null;
    } catch {
      return null;
    }
  }

  private safeReadWord(addr: number): number | null {
    try {
      return this.readWord(addr);
    } catch {
      return null;
    }
  }

  private trapInstructionAddr(rip: number): number {
    try {
      const b = this.emu.mem_read(rip - 2, 2) as Uint8Array;
      if (b[0] === 0xcd) return rip - 2;
      if (b[1] === 0xcc) return rip - 1;
      return rip;
    } catch {
      return rip;
    }
  }

  private exec(
    begin: number,
    until: number,
    count: number,
    detectStall: boolean,
    isPaused?: () => boolean
  ): void {
    this.memFault = null;
    this.trapFault = null;
    this.ioError = null;
    this.executedTrailingHlt = false;

    try {
      this.emu.emu_start(begin, until, 0, count);
    } catch (raw) {
      throw new CpuFault(this.buildEngineFault(raw));
    }

    const trapFault = this.trapFault as CpuFaultInfo | null;
    if (trapFault) {
      this.trapFault = null;
      throw new CpuFault({ ...trapFault, arch: this.arch });
    }

    const ioErr = this.ioError as Error | null;
    if (ioErr) {
      this.ioError = null;
      throw new CpuFault({
        kind: "IO_ERROR",
        pc: this.trapInstructionAddr(this.getRip()),
        arch: this.arch,
        detail: ioErr.message,
      });
    }

    if (this.exitedCleanly) return;

    const rip = this.getRip();

    if (this.requireRet && rip === this.codeEndAddr) {
      if (this.executedTrailingHlt) {
        throw new CpuFault({ kind: "HALT", pc: rip - 1, arch: this.arch });
      }
      if (
        this.lastBlockEnd === this.codeEndAddr &&
        this.lastBlockStart >= CODE_ADDR &&
        this.lastBlockStart < this.codeEndAddr
      ) {
        throw new CpuFault({
          kind: "MISSING_RET",
          pc: this.lastBlockStart,
          blockStart: this.lastBlockStart,
          blockEnd: this.lastBlockEnd,
          arch: this.arch,
        });
      }
      throw new CpuFault({
        kind: "MISSING_RET",
        pc:
          this.codeEndAddr > CODE_ADDR
            ? this.codeEndAddr - 1
            : this.codeEndAddr,
        arch: this.arch,
      });
    }

    if (!detectStall) return;

    if (
      rip === until ||
      rip >= EXIT_SENTINEL_ADDR ||
      (!this.requireRet && rip >= this.codeEndAddr) ||
      isPaused?.()
    ) {
      return;
    }

    if (this.lastBlockEnd === rip && this.readByte(rip - 1) === 0xf4) {
      throw new CpuFault({ kind: "HALT", pc: rip - 1, arch: this.arch });
    }

    const rsp = this.getRsp();
    throw new CpuFault({
      kind: "INSTRUCTION_LIMIT",
      pc: rip,
      instructionLimit: count,
      rsp,
      stackGrowthBytes: Math.max(0, this.initialRsp - rsp),
      arch: this.arch,
    });
  }

  private buildEngineFault(raw: unknown): CpuFaultInfo {
    const parsed = parseUnicornError(raw);
    const rip = this.getRip();
    const rsp = this.getRsp();
    const info: CpuFaultInfo = {
      kind: parsed.kind,
      pc: rip,
      detail: parsed.detail,
      rsp,
      arch: this.arch,
    };

    if (this.memFault) {
      info.memAddr = this.memFault.addr;
      info.memSize = this.memFault.size;
    }

    if (info.kind === "FETCH_UNMAPPED" || info.kind === "FETCH_PROT") {
      info.memAddr = info.memAddr ?? rip;
      info.blockStart = this.lastBlockStart;
      info.blockEnd = this.lastBlockEnd;
      info.pc =
        this.lastBlockEnd > this.lastBlockStart ? this.lastBlockStart : rip;
      const isRetOp =
        this.readByte(this.lastBlockEnd - 1) === 0xc3 ||
        this.readByte(this.lastBlockEnd - 3) === 0xc2;
      info.isRet =
        isRetOp && this.safeReadWord(rsp - this.wordSize()) === info.memAddr;
    } else if (
      (info.kind === "READ_UNMAPPED" || info.kind === "WRITE_UNMAPPED") &&
      info.memAddr !== undefined &&
      info.memAddr >= STACK_ADDR - STACK_GUARD_BYTES &&
      info.memAddr < STACK_ADDR
    ) {
      info.kind = "STACK_OVERFLOW";
    }

    return info;
  }

  isDone(): boolean {
    if (this.exitedCleanly) return true;
    const rip = this.getRip();
    return this.requireRet ? rip >= EXIT_SENTINEL_ADDR : rip >= this.codeEndAddr;
  }

  step(): boolean {
    if (!this.isReady() || this.isDone()) return true;
    const rip = this.getRip();
    const endAddr = this.codeEndAddr;

    if (this.requireRet && rip >= endAddr && !this.isInLibcStub(rip)) {
      throw new CpuFault({ kind: "MISSING_RET", pc: rip, arch: this.arch });
    }
    if (rip < endAddr || this.isInLibcStub(rip)) {
      this.exec(rip, endAddr, 1, false);
    }
    return this.isDone();
  }

  /**
   * Steps 1 source line (like SASM / GDB `step`): executes all expanded
   * instructions belonging to the current macro/source line, and steps into
   * `call` targets.
   */
  stepIntoLine(addressToLine: Record<number, number>): boolean {
    if (!this.isReady()) return true;
    const startLine = addressToLine[this.getRip()] ?? null;

    for (let i = 0; i < STEP_LINE_INSTRUCTION_LIMIT; i++) {
      const done = this.step();
      if (done) return true;

      const nextLine = addressToLine[this.getRip()] ?? null;
      if (nextLine !== null && nextLine !== startLine) {
        return false;
      }
    }

    return this.isDone();
  }

  /**
   * Steps over 1 source line (like SASM / GDB `next`): executes all expanded
   * instructions of the current line and runs any `call` subroutine to its
   * return address before pausing.
   */
  stepOverLine(addressToLine: Record<number, number>): boolean {
    if (!this.isReady()) return true;
    const startLine = addressToLine[this.getRip()] ?? null;

    for (let i = 0; i < STEP_LINE_INSTRUCTION_LIMIT; i++) {
      const prevRip = this.getRip();
      const prevRsp = this.getRsp();

      const done = this.step();
      if (done) return true;

      const nextRip = this.getRip();
      const nextRsp = this.getRsp();

      // Detect any x86 / x86-64 `call` instruction (pushes return address in [prevRip+2, prevRip+15])
      const ws = this.wordSize();
      if (nextRsp === prevRsp - ws) {
        const pushedAddr = this.readWord(nextRsp);
        if (
          pushedAddr >= prevRip + 2 &&
          pushedAddr <= prevRip + 15 &&
          nextRip !== pushedAddr
        ) {
          if (pushedAddr === this.codeEndAddr) {
            this.exec(nextRip, this.codeEndAddr, this.instructionLimit, true);
          } else {
            let returned = false;
            const hookHandle = this.emu.hook_add(
              this.uc.HOOK_CODE,
              () => {
                returned = true;
                this.emu.emu_stop();
              },
              {},
              pushedAddr,
              pushedAddr
            );
            try {
              this.exec(
                nextRip,
                this.codeEndAddr,
                this.instructionLimit,
                true,
                () => returned
              );
            } finally {
              this.emu.hook_del(hookHandle);
            }
          }
          if (this.isDone()) return true;
        }
      }

      const nextLine = addressToLine[this.getRip()] ?? null;
      if (nextLine !== null && nextLine !== startLine) {
        return false;
      }
    }

    return this.isDone();
  }

  run(): boolean {
    if (!this.isReady() || this.isDone()) return true;
    const rip = this.getRip();
    const endAddr = this.codeEndAddr;

    if (this.requireRet && rip >= endAddr && !this.isInLibcStub(rip)) {
      throw new CpuFault({ kind: "MISSING_RET", pc: rip, arch: this.arch });
    }
    if (rip < endAddr || this.isInLibcStub(rip)) {
      this.exec(rip, endAddr, this.instructionLimit, true);
    }
    return true;
  }

  /**
   * Continues execution until a breakpoint address is reached, `CMAIN`
   * returns via `ret` (or `codeEndAddr` when `requireRet` is false), or
   * `instructionLimit` instructions execute.
   * If already paused on a breakpoint, executes that instruction first before
   * checking breakpoints again (so loops re-trigger on the next iteration).
   */
  continueToBreakpoint(breakpointAddrs: Set<number>): {
    done: boolean;
    hitBreakpoint: boolean;
  } {
    if (!this.isReady() || this.isDone()) {
      return { done: true, hitBreakpoint: false };
    }
    const startRip = this.getRip();
    const endAddr = this.codeEndAddr;
    if (this.requireRet && startRip >= endAddr && !this.isInLibcStub(startRip)) {
      throw new CpuFault({ kind: "MISSING_RET", pc: startRip, arch: this.arch });
    }
    if (startRip >= endAddr && !this.isInLibcStub(startRip)) {
      return { done: true, hitBreakpoint: false };
    }

    if (breakpointAddrs.size === 0) {
      this.run();
      return { done: this.isDone(), hitBreakpoint: false };
    }

    let hitBreakpoint = false;
    let skipInitial = breakpointAddrs.has(startRip);

    const hookHandle = this.emu.hook_add(
      this.uc.HOOK_CODE,
      (_handle: unknown, address: number | bigint) => {
        const addr = Number(address);
        if (skipInitial && addr === startRip) {
          skipInitial = false;
          return;
        }
        if (breakpointAddrs.has(addr)) {
          hitBreakpoint = true;
          this.emu.emu_stop();
        }
      }
    );

    try {
      this.exec(
        startRip,
        endAddr,
        this.instructionLimit,
        true,
        () => hitBreakpoint
      );
    } finally {
      this.emu.hook_del(hookHandle);
    }

    return { done: !hitBreakpoint && this.isDone(), hitBreakpoint };
  }

  getRegisters(): Record<string, string> {
    if (!this.isReady()) return {};
    const segRegs = [
      ["CS", this.uc.X86_REG_CS],
      ["SS", this.uc.X86_REG_SS],
      ["DS", this.uc.X86_REG_DS],
      ["ES", this.uc.X86_REG_ES],
      ["FS", this.uc.X86_REG_FS],
      ["GS", this.uc.X86_REG_GS],
    ] as const;

    const snapshot: Record<string, string> = {};
    if (this.arch === "x86") {
      const regs32 = [
        ["EAX", this.uc.X86_REG_EAX],
        ["EBX", this.uc.X86_REG_EBX],
        ["ECX", this.uc.X86_REG_ECX],
        ["EDX", this.uc.X86_REG_EDX],
        ["ESI", this.uc.X86_REG_ESI],
        ["EDI", this.uc.X86_REG_EDI],
        ["EBP", this.uc.X86_REG_EBP],
        ["ESP", this.uc.X86_REG_ESP],
        ["EIP", this.uc.X86_REG_EIP],
        ["EFLAGS", this.uc.X86_REG_EFLAGS],
      ] as const;
      for (const [name, id] of regs32) {
        const val = this.emu.reg_read_i32(id) >>> 0;
        snapshot[name] = "0x" + val.toString(16).padStart(8, "0");
      }
      for (const [name, id] of segRegs) {
        const val = this.emu.reg_read_i32(id) & 0xffff;
        snapshot[name] = "0x" + val.toString(16).padStart(4, "0");
      }
      return snapshot;
    }

    const regs64 = [
      ["RAX", this.uc.X86_REG_RAX],
      ["RBX", this.uc.X86_REG_RBX],
      ["RCX", this.uc.X86_REG_RCX],
      ["RDX", this.uc.X86_REG_RDX],
      ["RSI", this.uc.X86_REG_RSI],
      ["RDI", this.uc.X86_REG_RDI],
      ["RBP", this.uc.X86_REG_RBP],
      ["RSP", this.uc.X86_REG_RSP],
      ["R8", this.uc.X86_REG_R8],
      ["R9", this.uc.X86_REG_R9],
      ["R10", this.uc.X86_REG_R10],
      ["R11", this.uc.X86_REG_R11],
      ["R12", this.uc.X86_REG_R12],
      ["R13", this.uc.X86_REG_R13],
      ["R14", this.uc.X86_REG_R14],
      ["R15", this.uc.X86_REG_R15],
      ["RIP", this.uc.X86_REG_RIP],
      ["EFLAGS", this.uc.X86_REG_EFLAGS],
    ] as const;

    for (const [name, id] of regs64) {
      const val = BigInt(this.emu.reg_read_i64(id));
      snapshot[name] =
        "0x" + BigInt.asUintN(64, val).toString(16).padStart(16, "0");
    }
    for (const [name, id] of segRegs) {
      const val = BigInt(this.emu.reg_read_i64(id));
      snapshot[name] =
        "0x" + BigInt.asUintN(16, val).toString(16).padStart(4, "0");
    }
    return snapshot;
  }

  getXmmRegisters(): XmmRegisterEntry[] {
    if (!this.isReady()) return [];
    const xmmIds = [
      ["XMM0", this.uc.X86_REG_XMM0],
      ["XMM1", this.uc.X86_REG_XMM1],
      ["XMM2", this.uc.X86_REG_XMM2],
      ["XMM3", this.uc.X86_REG_XMM3],
      ["XMM4", this.uc.X86_REG_XMM4],
      ["XMM5", this.uc.X86_REG_XMM5],
      ["XMM6", this.uc.X86_REG_XMM6],
      ["XMM7", this.uc.X86_REG_XMM7],
      ["XMM8", this.uc.X86_REG_XMM8],
      ["XMM9", this.uc.X86_REG_XMM9],
      ["XMM10", this.uc.X86_REG_XMM10],
      ["XMM11", this.uc.X86_REG_XMM11],
      ["XMM12", this.uc.X86_REG_XMM12],
      ["XMM13", this.uc.X86_REG_XMM13],
      ["XMM14", this.uc.X86_REG_XMM14],
      ["XMM15", this.uc.X86_REG_XMM15],
    ] as const;

    const count = this.arch === "x86" ? 8 : 16;
    const result: XmmRegisterEntry[] = [];
    for (let i = 0; i < count; i++) {
      const [name, id] = xmmIds[i]!;
      const bytes = this.emu.reg_read(id, 16) as Uint8Array;
      result.push(formatXmmBytes(name, bytes));
    }
    return result;
  }

  getFpuState(): FpuState {
    if (!this.isReady()) {
      return { st: [], fpsw: "0x0000", fpcw: "0x0000", fptag: "0x0000", mxcsr: "0x00000000" };
    }

    const stIds = [
      ["ST0", this.uc.X86_REG_ST0],
      ["ST1", this.uc.X86_REG_ST1],
      ["ST2", this.uc.X86_REG_ST2],
      ["ST3", this.uc.X86_REG_ST3],
      ["ST4", this.uc.X86_REG_ST4],
      ["ST5", this.uc.X86_REG_ST5],
      ["ST6", this.uc.X86_REG_ST6],
      ["ST7", this.uc.X86_REG_ST7],
    ] as const;

    const st: FpuRegisterEntry[] = [];
    for (const [name, id] of stIds) {
      const bytes = this.emu.reg_read(id, 10) as Uint8Array;
      let hex = "0x";
      for (let i = 9; i >= 0; i--) {
        hex += bytes[i]!.toString(16).padStart(2, "0");
      }
      st.push({
        name,
        value: formatFloat(decodeFloat80(bytes)),
        hex,
      });
    }

    const readHex = (id: number, size: number) => {
      try {
        const b = this.emu.reg_read(id, size) as Uint8Array;
        let h = "0x";
        for (let i = size - 1; i >= 0; i--) {
          h += b[i]!.toString(16).padStart(2, "0");
        }
        return h;
      } catch {
        return "0x" + "0".repeat(size * 2);
      }
    };

    return {
      st,
      fpsw: readHex(this.uc.X86_REG_FPSW, 2),
      fpcw: readHex(this.uc.X86_REG_FPCW, 2),
      fptag: readHex(this.uc.X86_REG_FPTAG, 2),
      mxcsr: readHex(this.uc.X86_REG_MXCSR, 4),
    };
  }

  setRegister(name: string, value: bigint): boolean {
    if (!this.isReady()) return false;
    const upper = name.replace(/^\$/, "").toUpperCase();
    const map64: Record<string, number> = {
      RAX: this.uc.X86_REG_RAX,
      RBX: this.uc.X86_REG_RBX,
      RCX: this.uc.X86_REG_RCX,
      RDX: this.uc.X86_REG_RDX,
      RSI: this.uc.X86_REG_RSI,
      RDI: this.uc.X86_REG_RDI,
      RBP: this.uc.X86_REG_RBP,
      RSP: this.uc.X86_REG_RSP,
      R8: this.uc.X86_REG_R8,
      R9: this.uc.X86_REG_R9,
      R10: this.uc.X86_REG_R10,
      R11: this.uc.X86_REG_R11,
      R12: this.uc.X86_REG_R12,
      R13: this.uc.X86_REG_R13,
      R14: this.uc.X86_REG_R14,
      R15: this.uc.X86_REG_R15,
      RIP: this.uc.X86_REG_RIP,
      EFLAGS: this.uc.X86_REG_EFLAGS,
    };
    const map32: Record<string, number> = {
      EAX: this.uc.X86_REG_EAX,
      EBX: this.uc.X86_REG_EBX,
      ECX: this.uc.X86_REG_ECX,
      EDX: this.uc.X86_REG_EDX,
      ESI: this.uc.X86_REG_ESI,
      EDI: this.uc.X86_REG_EDI,
      EBP: this.uc.X86_REG_EBP,
      ESP: this.uc.X86_REG_ESP,
      EIP: this.uc.X86_REG_EIP,
      EFLAGS: this.uc.X86_REG_EFLAGS,
    };

    if (this.arch === "x86") {
      if (map32[upper] !== undefined) {
        this.emu.reg_write_i32(map32[upper], Number(BigInt.asIntN(32, value)));
        return true;
      }
      return false;
    }

    if (map64[upper] !== undefined) {
      this.emu.reg_write_i64(map64[upper], BigInt.asIntN(64, value));
      return true;
    }
    if (map32[upper] !== undefined) {
      this.emu.reg_write_i32(map32[upper], Number(BigInt.asIntN(32, value)));
      return true;
    }
    return false;
  }

  readMemory(addr: number, length: number): Uint8Array {
    if (!this.isReady()) return new Uint8Array(0);
    return this.emu.mem_read(addr, length) as Uint8Array;
  }

  /**
   * Reads up to `slots` machine-word slots from the emulated stack starting at RSP/ESP.
   */
  readStack(slots = 8): StackSlot[] {
    if (!this.isReady()) return [];
    const rsp = this.getRsp();
    const ws = this.wordSize();
    const spName = this.arch === "x86" ? "ESP" : "RSP";
    const stackLimit = STACK_ADDR + MEM_SIZE;
    const result: StackSlot[] = [];

    for (let i = 0; i < slots; i++) {
      const addr = rsp + i * ws;
      if (addr < STACK_ADDR || addr + ws > stackLimit) break;
      try {
        const bytes = this.emu.mem_read(addr, ws) as Uint8Array;
        const view = new DataView(bytes.buffer, bytes.byteOffset, ws);
        const val =
          ws === 4
            ? BigInt(view.getUint32(0, true))
            : view.getBigUint64(0, true);
        result.push({
          address: "0x" + addr.toString(16),
          offsetLabel: i === 0 ? spName : `${spName}+${i * ws}`,
          hex: "0x" + val.toString(16).padStart(ws * 2, "0"),
          dec: BigInt.asIntN(ws * 8, val).toString(10),
        });
      } catch {
        break;
      }
    }

    return result;
  }

  dispose(): void {
    if (this.emu) {
      this.emu.close();
      this.emu = null;
    }
  }
}
