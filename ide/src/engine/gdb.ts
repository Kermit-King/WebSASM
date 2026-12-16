import type { ArchMode, FpuState, XmmRegisterEntry } from "./constants";
import { readNullTerminatedString } from "./io";
import { formatMemoryBytes, resolveWatchAddress, type WatchFormat, type WatchSize } from "./memory";

export interface GdbEmulatorAdapter {
  isReady(): boolean;
  isDone(): boolean;
  getArch(): ArchMode;
  getRip(): number;
  getRegisters(): Record<string, string>;
  getXmmRegisters(): XmmRegisterEntry[];
  getFpuState(): FpuState;
  readMemory(addr: number, length: number): Uint8Array;
  setRegister(name: string, value: bigint): boolean;
  step(): boolean;
  stepIntoLine(addressToLine: Record<number, number>): boolean;
  stepOverLine(addressToLine: Record<number, number>): boolean;
  continueToBreakpoint(breakpointAddrs: Set<number>): {
    done: boolean;
    hitBreakpoint: boolean;
  };
}

export interface GdbContext {
  emulator: GdbEmulatorAdapter;
  addressToLine: Record<number, number>;
  lineToAddr: Record<number, number>;
  symbolMap: Record<string, number>;
  breakpointLines: number[];
  setBreakpointLines: (lines: number[]) => void;
  resolveBreakpointAddresses: () => Set<number>;
}

export interface GdbResult {
  output: string;
  isError?: boolean;
  stateChanged?: boolean;
  done?: boolean;
  hitBreakpoint?: boolean;
  breakpoints?: number[];
}

const GDB_HELP = [
  "WebSASM GDB Commands:",
  "  c | continue              Continue to next breakpoint or end",
  "  n | next                  Step over 1 source line",
  "  s | step                  Step into 1 source line",
  "  ni | si                   Step 1 machine instruction",
  "  b <line|symbol|*0xaddr>   Set breakpoint",
  "  d [line|all]              Delete breakpoint(s)",
  "  i r [reg...]              Show general registers (info registers)",
  "  i v | i xmm               Show XMM vector registers",
  "  i f | info float          Show x87 FPU registers (ST0-ST7)",
  "  i b | info breakpoints    List breakpoints",
  "  p[/x|d|u|t|c|f|s] <expr>  Print register, symbol, or expression",
  "  x/[N][fmt][size] <addr>   Examine memory (e.g. x/4gx $rsp, x/s msg)",
  "  set $reg = <val>          Modify register value (e.g. set $rax = 42)",
  "  clear                     Clear console output",
].join("\n");

function parseIntegerLiteral(raw: string): bigint | null {
  const s = raw.trim();
  if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(s)) {
    const neg = s.startsWith("-");
    const clean = s.replace(/^[+-]/, "");
    return neg ? -BigInt(clean) : BigInt(clean);
  }
  if (/^[+-]?0[bB][01]+$/.test(s)) {
    const neg = s.startsWith("-");
    const clean = s.replace(/^[+-]/, "");
    return neg ? -BigInt(clean) : BigInt(clean);
  }
  if (/^[+-]?\d+$/.test(s)) {
    return BigInt(s);
  }
  return null;
}

function stripDollarRegisters(expr: string): string {
  return expr.replace(/\$([A-Za-z][A-Za-z0-9]*)/g, "$1");
}

const SUBREG_32_TO_64: Record<string, string> = {
  EAX: "RAX",
  EBX: "RBX",
  RCX: "RCX",
  ECX: "RCX",
  EDX: "RDX",
  ESI: "RSI",
  EDI: "RDI",
  EBP: "RBP",
  ESP: "RSP",
  EIP: "RIP",
};

function expandRegisterLookup(
  registers: Record<string, string>,
  arch: ArchMode
): Record<string, string> {
  if (arch === "x86") return registers;
  const expanded: Record<string, string> = { ...registers };
  for (const [sub32, full64] of Object.entries(SUBREG_32_TO_64)) {
    if (sub32 !== full64 && registers[full64] !== undefined && expanded[sub32] === undefined) {
      const low32 = BigInt.asUintN(32, BigInt(registers[full64]!));
      expanded[sub32] = "0x" + low32.toString(16).padStart(8, "0");
    }
  }
  return expanded;
}

function is32BitRegName(name: string): boolean {
  const upper = name.replace(/^\$/, "").toUpperCase();
  return (
    upper in SUBREG_32_TO_64 &&
    upper !== "RCX"
  );
}

function resolveAddressExpr(
  expr: string,
  symbols: Record<string, number>,
  registers: Record<string, string>,
  arch: ArchMode
): number | null {
  const cleaned = stripDollarRegisters(expr.trim()).replace(/^&/, "");
  return resolveWatchAddress(
    cleaned,
    symbols,
    expandRegisterLookup(registers, arch)
  );
}

function formatScalarWithGdbFmt(
  val: bigint,
  fmt: string,
  wordBits: 32 | 64
): string {
  const unsigned = BigInt.asUintN(wordBits, val);
  const signed = BigInt.asIntN(wordBits, val);
  switch (fmt) {
    case "x":
      return "0x" + unsigned.toString(16);
    case "u":
      return unsigned.toString(10);
    case "t":
      return "0b" + unsigned.toString(2);
    case "c": {
      const code = Number(unsigned & 0xffn);
      const ch = code >= 32 && code <= 126 ? `'${String.fromCharCode(code)}'` : `'\\x${code.toString(16).padStart(2, "0")}'`;
      return `${code} ${ch}`;
    }
    case "f": {
      const buf = new ArrayBuffer(8);
      const dv = new DataView(buf);
      if (wordBits === 32) {
        dv.setUint32(0, Number(unsigned), true);
        return String(dv.getFloat32(0, true));
      }
      dv.setBigUint64(0, unsigned, true);
      return String(dv.getFloat64(0, true));
    }
    case "d":
    default:
      return signed.toString(10);
  }
}

function readGdbCString(emulator: GdbEmulatorAdapter, addr: number): string {
  return readNullTerminatedString(
    { mem_read: (a: number, len: number) => emulator.readMemory(a, len) },
    addr
  );
}

export function executeGdbCommand(
  rawCommand: string,
  ctx: GdbContext
): GdbResult {
  const trimmed = rawCommand.trim();
  if (!trimmed) return { output: "" };

  const parts = trimmed.split(/\s+/);
  const cmd = parts[0]!.toLowerCase();
  const rest = trimmed.slice(parts[0]!.length).trim();

  if (cmd === "help" || cmd === "h" || cmd === "?") {
    return { output: GDB_HELP };
  }

  if (!ctx.emulator.isReady()) {
    return {
      output: "No active debug session. Click Debug (F5) first.",
      isError: true,
    };
  }

  const arch = ctx.emulator.getArch();
  const wordBits: 32 | 64 = arch === "x86" ? 32 : 64;
  const wordSize: WatchSize = arch === "x86" ? 4 : 8;
  const ipLabel = arch === "x86" ? "EIP" : "RIP";

  // Execution control commands
  if (cmd === "c" || cmd === "cont" || cmd === "continue") {
    const { done, hitBreakpoint } = ctx.emulator.continueToBreakpoint(
      ctx.resolveBreakpointAddresses()
    );
    const rip = ctx.emulator.getRip();
    const line = ctx.addressToLine[rip] ?? null;
    const output = done
      ? "Program finished."
      : hitBreakpoint && line !== null
        ? `Hit breakpoint at line ${line} (0x${rip.toString(16)}).`
        : `Stopped at ${ipLabel} = 0x${rip.toString(16)}${line !== null ? ` (line ${line})` : ""}.`;
    return { output, stateChanged: true, done, hitBreakpoint };
  }

  if (cmd === "n" || cmd === "next") {
    const done = ctx.emulator.stepOverLine(ctx.addressToLine);
    const rip = ctx.emulator.getRip();
    const line = ctx.addressToLine[rip] ?? null;
    return {
      output: done
        ? "Program finished."
        : `Stepped over -> ${line !== null ? `line ${line} ` : ""}(0x${rip.toString(16)}).`,
      stateChanged: true,
      done,
    };
  }

  if (cmd === "s" || cmd === "step") {
    const done = ctx.emulator.stepIntoLine(ctx.addressToLine);
    const rip = ctx.emulator.getRip();
    const line = ctx.addressToLine[rip] ?? null;
    return {
      output: done
        ? "Program finished."
        : `Stepped into -> ${line !== null ? `line ${line} ` : ""}(0x${rip.toString(16)}).`,
      stateChanged: true,
      done,
    };
  }

  if (cmd === "ni" || cmd === "nexti" || cmd === "si" || cmd === "stepi") {
    const done = ctx.emulator.step();
    const rip = ctx.emulator.getRip();
    const line = ctx.addressToLine[rip] ?? null;
    return {
      output: done
        ? "Program finished."
        : `${ipLabel} = 0x${rip.toString(16)}${line !== null ? ` (line ${line})` : ""}`,
      stateChanged: true,
      done,
    };
  }

  // Breakpoints
  if (cmd === "b" || cmd === "br" || cmd === "break") {
    if (!rest) {
      return { output: "Usage: b <line | symbol | *0xaddr>", isError: true };
    }
    let targetLine: number | null = null;
    if (/^\d+$/.test(rest)) {
      targetLine = parseInt(rest, 10);
    } else if (rest.startsWith("*")) {
      const addrVal = parseIntegerLiteral(rest.slice(1));
      if (addrVal !== null) {
        targetLine = ctx.addressToLine[Number(addrVal)] ?? null;
      }
    } else {
      const symName = rest.toUpperCase() === "CMAIN" ? "main" : rest;
      const addr =
        ctx.symbolMap[symName] ??
        ctx.symbolMap[rest] ??
        Object.entries(ctx.symbolMap).find(
          ([k]) => k.toLowerCase() === symName.toLowerCase()
        )?.[1];
      if (addr !== undefined) {
        targetLine = ctx.addressToLine[addr] ?? null;
      }
    }

    if (targetLine === null || targetLine <= 0) {
      return {
        output: `Could not resolve breakpoint target "${rest}".`,
        isError: true,
      };
    }

    const nextLines = Array.from(
      new Set([...ctx.breakpointLines, targetLine])
    ).sort((a, b) => a - b);
    ctx.setBreakpointLines(nextLines);
    const addr = ctx.lineToAddr[targetLine];
    return {
      output:
        addr !== undefined
          ? `Breakpoint set at line ${targetLine} (0x${addr.toString(16)}).`
          : `Breakpoint set at line ${targetLine}.`,
      breakpoints: nextLines,
    };
  }

  if (cmd === "d" || cmd === "del" || cmd === "delete") {
    if (!rest || rest.toLowerCase() === "all") {
      ctx.setBreakpointLines([]);
      return { output: "Deleted all breakpoints.", breakpoints: [] };
    }
    if (!/^\d+$/.test(rest)) {
      return { output: "Usage: d [line | all]", isError: true };
    }
    const line = parseInt(rest, 10);
    const prevLen = ctx.breakpointLines.length;
    const nextLines = ctx.breakpointLines.filter((l) => l !== line);
    ctx.setBreakpointLines(nextLines);
    return {
      output:
        nextLines.length < prevLen
          ? `Deleted breakpoint at line ${line}.`
          : `No breakpoint found at line ${line}.`,
      breakpoints: nextLines,
    };
  }

  // `info` commands
  if (cmd === "i" || cmd === "info") {
    const sub = (parts[1] ?? "").toLowerCase();
    if (sub === "r" || sub === "reg" || sub === "regs" || sub === "registers") {
      const baseRegs = ctx.emulator.getRegisters();
      const filters = parts.slice(2).map((r) => r.replace(/^\$/, "").toUpperCase());
      const expanded = expandRegisterLookup(baseRegs, arch);
      const entries =
        filters.length > 0
          ? filters
              .filter((f) => expanded[f] !== undefined)
              .map((f): [string, string] => [f, expanded[f]!])
          : Object.entries(baseRegs);
      if (entries.length === 0) {
        return { output: `Unknown register(s): ${parts.slice(2).join(" ")}`, isError: true };
      }
      const lines = entries.map(([k, hex]) => {
        const bits: 32 | 64 = is32BitRegName(k) ? 32 : wordBits;
        return `${k.padEnd(7)} ${hex}  (${BigInt.asIntN(bits, BigInt(hex)).toString(10)})`;
      });
      return { output: lines.join("\n") };
    }

    if (sub === "v" || sub === "vec" || sub === "vector" || sub === "xmm") {
      const xmms = ctx.emulator.getXmmRegisters();
      const fpu = ctx.emulator.getFpuState();
      const lines = xmms.map(
        (x) => `${x.name.padEnd(6)} f64=[${x.f64[0]}, ${x.f64[1]}]  ${x.hex}`
      );
      lines.push(`MXCSR  ${fpu.mxcsr}`);
      return { output: lines.join("\n") };
    }

    if (sub === "f" || sub === "float" || sub === "fpu") {
      const fpu = ctx.emulator.getFpuState();
      const lines = fpu.st.map(
        (s) => `${s.name.padEnd(4)} ${s.value.padEnd(16)} (${s.hex})`
      );
      lines.push(`FPSW=${fpu.fpsw}  FPCW=${fpu.fpcw}  FPTAG=${fpu.fptag}`);
      return { output: lines.join("\n") };
    }

    if (sub === "b" || sub === "bp" || sub === "break" || sub === "breakpoints") {
      if (ctx.breakpointLines.length === 0) {
        return { output: "No breakpoints set." };
      }
      const lines = ctx.breakpointLines.map((line, idx) => {
        const addr = ctx.lineToAddr[line];
        return `#${idx + 1}  line ${line}${addr !== undefined ? `  (0x${addr.toString(16)})` : ""}`;
      });
      return { output: lines.join("\n") };
    }

    return {
      output: "Unknown info subcommand. Try: i r, i v, i f, i b",
      isError: true,
    };
  }

  // `set $reg = val`
  if (cmd === "set") {
    const match = rest.match(/^\$?([A-Za-z][A-Za-z0-9]*)\s*=\s*(.+)$/);
    if (!match) {
      return { output: "Usage: set $reg = <value> (e.g. set $rax = 0x2a)", isError: true };
    }
    const regName = match[1]!;
    const val = parseIntegerLiteral(match[2]!);
    if (val === null) {
      return { output: `Invalid numeric value: "${match[2]}"`, isError: true };
    }
    const ok = ctx.emulator.setRegister(regName, val);
    if (!ok) {
      return {
        output: `Unknown or unsupported register "${regName}" in ${arch} mode.`,
        isError: true,
      };
    }
    const targetBits: 32 | 64 = is32BitRegName(regName) ? 32 : wordBits;
    return {
      output: `$${regName.toLowerCase()} = ${formatScalarWithGdbFmt(val, "x", targetBits)} (${BigInt.asIntN(targetBits, val).toString(10)})`,
      stateChanged: true,
    };
  }

  // `p[/fmt] <expr>` / `print[/fmt] <expr>`
  const printMatch = cmd.match(/^(?:p|print)(?:\/([xdutcfs]))?$/);
  if (printMatch) {
    if (!rest) {
      return { output: "Usage: p[/x|d|u|t|c|f|s] <expr>", isError: true };
    }
    const fmt = printMatch[1] ?? "d";
    const baseRegs = ctx.emulator.getRegisters();
    const regs = expandRegisterLookup(baseRegs, arch);
    const cleaned = stripDollarRegisters(rest);
    const upper = cleaned.toUpperCase();

    // Direct GPR (including 32-bit sub-registers in x64 mode)
    if (regs[upper] !== undefined) {
      const val = BigInt(regs[upper]!);
      if (fmt === "s") {
        try {
          const str = readGdbCString(ctx.emulator, Number(val));
          return { output: `0x${val.toString(16)} "${str}"` };
        } catch {
          return {
            output: `Cannot access memory at address 0x${val.toString(16)}.`,
            isError: true,
          };
        }
      }
      const regBits: 32 | 64 = is32BitRegName(upper) ? 32 : wordBits;
      return { output: `${rest} = ${formatScalarWithGdbFmt(val, fmt, regBits)}` };
    }

    // Direct XMM register
    const xmm = ctx.emulator.getXmmRegisters().find((x) => x.name === upper);
    if (xmm) {
      const valStr =
        fmt === "x"
          ? xmm.hex
          : fmt === "d"
            ? `[${xmm.i32.join(", ")}]`
            : fmt === "u"
              ? `[${xmm.i32.map((v) => v >>> 0).join(", ")}]`
              : `[${xmm.f64[0]}, ${xmm.f64[1]}]`;
      return { output: `${rest} = ${valStr}` };
    }

    // Direct FPU ST0..ST7
    const st = ctx.emulator.getFpuState().st.find((s) => s.name === upper);
    if (st) {
      return { output: `${rest} = ${fmt === "x" ? st.hex : st.value}` };
    }

    // Address-of symbol `&var`
    if (rest.startsWith("&")) {
      const addr = resolveAddressExpr(rest, ctx.symbolMap, baseRegs, arch);
      if (addr === null) {
        return { output: `Unknown symbol: "${rest.slice(1)}"`, isError: true };
      }
      return { output: `${rest} = 0x${addr.toString(16)}` };
    }

    // Numeric literal (or `/s` C-string read at literal address)
    const lit = parseIntegerLiteral(rest);
    if (lit !== null) {
      if (fmt === "s") {
        const addrNum = Number(lit);
        try {
          const str = readGdbCString(ctx.emulator, addrNum);
          return { output: `0x${addrNum.toString(16)} "${str}"` };
        } catch {
          return {
            output: `Cannot access memory at address 0x${addrNum.toString(16)}.`,
            isError: true,
          };
        }
      }
      return { output: `${rest} = ${formatScalarWithGdbFmt(lit, fmt, wordBits)}` };
    }

    // Memory / symbol lookup
    const addr = resolveAddressExpr(rest, ctx.symbolMap, baseRegs, arch);
    if (addr === null) {
      return { output: `Cannot evaluate "${rest}".`, isError: true };
    }
    try {
      if (fmt === "s") {
        const str = readGdbCString(ctx.emulator, addr);
        return { output: `0x${addr.toString(16)} "${str}"` };
      }
      const bytes = ctx.emulator.readMemory(addr, wordSize);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, wordSize);
      const val =
        wordSize === 4 ? BigInt(dv.getUint32(0, true)) : dv.getBigUint64(0, true);
      return {
        output: `${rest} (0x${addr.toString(16)}) = ${formatScalarWithGdbFmt(val, fmt, wordBits)}`,
      };
    } catch {
      return {
        output: `Cannot access memory at address 0x${addr.toString(16)}.`,
        isError: true,
      };
    }
  }

  // `x/[N][fmt][size]` or `x/[N][size][fmt]` (e.g. `x/4gx $rsp` or `x/4xg $rsp`)
  const xMatch = cmd.match(/^x(?:\/(\d*)([xdutcfsbhwg]*))?$/);
  if (xMatch) {
    if (!rest) {
      return {
        output: "Usage: x/[count][fmt][size] <addr> (e.g. x/4gx $rsp, x/s msg)",
        isError: true,
      };
    }
    const count = Math.max(1, Math.min(64, parseInt(xMatch[1] || "1", 10)));
    const specChars = xMatch[2] ?? "";
    let fmtChar = "";
    let sizeChar = "";
    for (const ch of specChars) {
      if ("xdutcfs".includes(ch)) fmtChar = ch;
      else if ("bhwg".includes(ch)) sizeChar = ch;
    }
    if (!fmtChar) fmtChar = "x";
    if (!sizeChar) sizeChar = fmtChar === "s" || fmtChar === "c" ? "b" : "w";
    const sizeMap: Record<string, WatchSize> = { b: 1, h: 2, w: 4, g: 8 };
    const elemSize: WatchSize = sizeMap[sizeChar] ?? 4;

    const regs = ctx.emulator.getRegisters();
    const addr = resolveAddressExpr(rest, ctx.symbolMap, regs, arch);
    if (addr === null) {
      return { output: `Cannot resolve address "${rest}".`, isError: true };
    }

    try {
      if (fmtChar === "s") {
        const lines: string[] = [];
        let cursor = addr;
        for (let i = 0; i < count; i++) {
          const str = readGdbCString(ctx.emulator, cursor);
          lines.push(`0x${cursor.toString(16)}: "${str}"`);
          cursor += new TextEncoder().encode(str).length + 1;
        }
        return { output: lines.join("\n") };
      }

      const fmtMap: Record<string, WatchFormat> = {
        x: "hex",
        d: "int",
        u: "uint",
        t: "bin",
        c: "char",
        f: "float",
      };
      const watchFmt: WatchFormat = fmtMap[fmtChar] ?? "hex";
      const bytes = ctx.emulator.readMemory(addr, elemSize * count);
      const itemsPerRow = elemSize === 8 ? 2 : elemSize === 1 ? 8 : 4;
      const rows: string[] = [];
      for (let i = 0; i < count; i += itemsPerRow) {
        const rowCount = Math.min(itemsPerRow, count - i);
        const rowAddr = addr + i * elemSize;
        const vals: string[] = [];
        for (let j = 0; j < rowCount; j++) {
          const slice = bytes.subarray((i + j) * elemSize, (i + j + 1) * elemSize);
          vals.push(formatMemoryBytes(slice, elemSize, watchFmt, 1));
        }
        rows.push(`0x${rowAddr.toString(16)}:  ${vals.join("  ")}`);
      }
      return { output: rows.join("\n") };
    } catch {
      return {
        output: `Cannot access memory at address 0x${addr.toString(16)}.`,
        isError: true,
      };
    }
  }

  return {
    output: `Unknown command "${trimmed}". Type "help" for available GDB commands.`,
    isError: true,
  };
}
