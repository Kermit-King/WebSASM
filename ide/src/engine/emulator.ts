import MUnicorn from "@alexaltea/unicorn-js";
import {
  CODE_ADDR,
  MEM_SIZE,
  RUN_INSTRUCTION_LIMIT,
  STACK_ADDR,
  STEP_LINE_INSTRUCTION_LIMIT,
  wasmAssetUrl,
} from "./constants";
import { attachIoHook, StdinBuffer } from "./io";
import type { StackSlot } from "./memory";

export interface EmulatorLoadOptions {
  stdin?: string;
  onStdout?: (text: string) => void;
  entryAddr?: number;
  codeEndAddr?: number;
}

/**
 * Manages the Unicorn x86-64 emulator instance, virtual memory, and register reads.
 */
export class CpuEmulator {
  private uc: any = null;
  private emu: any = null;
  private entryAddr = CODE_ADDR;
  private codeEndAddr = CODE_ADDR;
  private stdin = new StdinBuffer();
  private ioError: Error | null = null;

  isReady(): boolean {
    return this.emu !== null && this.uc !== null;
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

    this.entryAddr = options.entryAddr ?? CODE_ADDR;
    this.codeEndAddr = options.codeEndAddr ?? CODE_ADDR + bytes.length;
    this.ioError = null;
    this.stdin.reset(options.stdin ?? "");

    this.emu = new this.uc.Unicorn(this.uc.ARCH_X86, this.uc.MODE_64);
    this.emu.mem_map(CODE_ADDR, MEM_SIZE, this.uc.PROT_ALL);
    this.emu.mem_map(
      STACK_ADDR,
      MEM_SIZE,
      this.uc.PROT_READ | this.uc.PROT_WRITE
    );
    this.emu.mem_write(CODE_ADDR, bytes);

    // Push `codeEndAddr` as the sentinel return address so `ret` in `CMAIN`
    // cleanly terminates execution instead of jumping to 0x0.
    const stackTop = STACK_ADDR + MEM_SIZE - 0x1000;
    const initialRsp = stackTop - 8;
    const retAddrBuf = new Uint8Array(8);
    new DataView(retAddrBuf.buffer).setBigUint64(
      0,
      BigInt(this.codeEndAddr),
      true
    );
    this.emu.mem_write(initialRsp, retAddrBuf);

    this.emu.reg_write_i64(this.uc.X86_REG_RSP, initialRsp);
    this.emu.reg_write_i64(this.uc.X86_REG_RIP, this.entryAddr);

    attachIoHook(this.uc, this.emu, {
      onStdout: (text) => options.onStdout?.(text),
      stdin: this.stdin,
      onError: (err) => {
        this.ioError = err;
      },
    });
  }

  getRip(): number {
    if (!this.isReady()) return CODE_ADDR;
    return Number(this.emu.reg_read_i64(this.uc.X86_REG_RIP));
  }

  getRsp(): number {
    if (!this.isReady()) return STACK_ADDR + MEM_SIZE - 0x1000;
    return Number(this.emu.reg_read_i64(this.uc.X86_REG_RSP));
  }

  private readU64(addr: number): number {
    const bytes = this.emu.mem_read(addr, 8) as Uint8Array;
    const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
    return Number(view.getBigUint64(0, true));
  }

  isDone(): boolean {
    return this.getRip() >= this.codeEndAddr;
  }

  step(): boolean {
    if (!this.isReady()) return true;
    const rip = this.getRip();
    const endAddr = this.codeEndAddr;
    this.ioError = null;

    if (rip < endAddr) {
      this.emu.emu_start(rip, endAddr, 0, 1);
    }
    this.throwIfIoError();
    return this.getRip() >= endAddr;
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

      // Detect any x86-64 `call` instruction (pushes return address in [prevRip+2, prevRip+15])
      if (nextRsp === prevRsp - 8) {
        const pushedAddr = this.readU64(nextRsp);
        if (
          pushedAddr >= prevRip + 2 &&
          pushedAddr <= prevRip + 15 &&
          nextRip !== pushedAddr
        ) {
          this.ioError = null;
          this.emu.emu_start(nextRip, pushedAddr, 0, RUN_INSTRUCTION_LIMIT);
          this.throwIfIoError();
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
    if (!this.isReady()) return true;
    const rip = this.getRip();
    const endAddr = this.codeEndAddr;
    this.ioError = null;

    if (rip < endAddr) {
      this.emu.emu_start(rip, endAddr, 0, RUN_INSTRUCTION_LIMIT);
    }
    this.throwIfIoError();
    return true;
  }

  /**
   * Continues execution until a breakpoint address is reached, `codeEndAddr`
   * is reached, or `RUN_INSTRUCTION_LIMIT` instructions execute.
   * If already paused on a breakpoint, executes that instruction first before
   * checking breakpoints again (so loops re-trigger on the next iteration).
   */
  continueToBreakpoint(breakpointAddrs: Set<number>): {
    done: boolean;
    hitBreakpoint: boolean;
  } {
    if (!this.isReady()) return { done: true, hitBreakpoint: false };
    const startRip = this.getRip();
    const endAddr = this.codeEndAddr;
    if (startRip >= endAddr) return { done: true, hitBreakpoint: false };

    if (breakpointAddrs.size === 0) {
      this.run();
      return { done: this.isDone(), hitBreakpoint: false };
    }

    let hitBreakpoint = false;
    let skipInitial = breakpointAddrs.has(startRip);
    this.ioError = null;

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
      this.emu.emu_start(startRip, endAddr, 0, RUN_INSTRUCTION_LIMIT);
    } finally {
      this.emu.hook_del(hookHandle);
    }

    this.throwIfIoError();
    return { done: !hitBreakpoint && this.isDone(), hitBreakpoint };
  }

  private throwIfIoError(): void {
    if (this.ioError) {
      const err = this.ioError;
      this.ioError = null;
      throw err;
    }
  }

  getRegisters(): Record<string, string> {
    if (!this.isReady()) return {};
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

    const segRegs = [
      ["CS", this.uc.X86_REG_CS],
      ["SS", this.uc.X86_REG_SS],
      ["DS", this.uc.X86_REG_DS],
      ["ES", this.uc.X86_REG_ES],
      ["FS", this.uc.X86_REG_FS],
      ["GS", this.uc.X86_REG_GS],
    ] as const;

    const snapshot: Record<string, string> = {};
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

  readMemory(addr: number, length: number): Uint8Array {
    if (!this.isReady()) return new Uint8Array(0);
    return this.emu.mem_read(addr, length) as Uint8Array;
  }

  /**
   * Reads up to `slots` 64-bit qwords from the emulated stack starting at RSP.
   */
  readStack(slots = 8): StackSlot[] {
    if (!this.isReady()) return [];
    const rsp = this.getRsp();
    const stackLimit = STACK_ADDR + MEM_SIZE;
    const result: StackSlot[] = [];

    for (let i = 0; i < slots; i++) {
      const addr = rsp + i * 8;
      if (addr < STACK_ADDR || addr + 8 > stackLimit) break;
      try {
        const bytes = this.emu.mem_read(addr, 8) as Uint8Array;
        const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
        const val = view.getBigUint64(0, true);
        result.push({
          address: "0x" + addr.toString(16),
          offsetLabel: i === 0 ? "RSP" : `RSP+${i * 8}`,
          hex: "0x" + val.toString(16).padStart(16, "0"),
          dec: BigInt.asIntN(64, val).toString(10),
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
