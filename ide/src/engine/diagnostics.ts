import { MEM_SIZE, type ArchMode } from "./constants";

export type CpuFaultKind =
  | "READ_UNMAPPED"
  | "WRITE_UNMAPPED"
  | "FETCH_UNMAPPED"
  | "READ_PROT"
  | "WRITE_PROT"
  | "FETCH_PROT"
  | "INVALID_INSTRUCTION"
  | "DIVIDE_ERROR"
  | "INTERRUPT"
  | "SYSCALL"
  | "HALT"
  | "MISSING_RET"
  | "STACK_OVERFLOW"
  | "INSTRUCTION_LIMIT"
  | "IO_ERROR"
  | "UNKNOWN";

export interface CpuFaultInfo {
  kind: CpuFaultKind;
  pc: number;
  arch?: ArchMode;
  memAddr?: number;
  memSize?: number;
  intno?: number;
  isRet?: boolean;
  blockStart?: number;
  blockEnd?: number;
  instructionLimit?: number;
  stackGrowthBytes?: number;
  rsp?: number;
  detail?: string;
}

export class CpuFault extends Error {
  info: CpuFaultInfo;

  constructor(info: CpuFaultInfo) {
    super(info.detail ?? info.kind);
    this.name = "CpuFault";
    this.info = info;
  }
}

const UNICORN_CODE_MAP: Record<string, CpuFaultKind> = {
  READ_UNMAPPED: "READ_UNMAPPED",
  WRITE_UNMAPPED: "WRITE_UNMAPPED",
  FETCH_UNMAPPED: "FETCH_UNMAPPED",
  READ_PROT: "READ_PROT",
  WRITE_PROT: "WRITE_PROT",
  FETCH_PROT: "FETCH_PROT",
  INSN_INVALID: "INVALID_INSTRUCTION",
};

export function parseUnicornError(raw: unknown): {
  kind: CpuFaultKind;
  detail: string;
} {
  const text = raw instanceof Error ? raw.message : String(raw);
  const detailMatch = text.match(/failed with code \d+:\n(.*)/s);
  const detail = detailMatch ? detailMatch[1].trim() : text;
  const codeMatch = text.match(/UC_ERR_([A-Z_]+)/);
  const kind = (codeMatch && UNICORN_CODE_MAP[codeMatch[1]]) || "UNKNOWN";
  return { kind, detail };
}

export function resolveFaultLine(
  info: CpuFaultInfo,
  addressToLine: Record<number, number>
): number | null {
  if (
    (info.kind === "FETCH_UNMAPPED" ||
      info.kind === "FETCH_PROT" ||
      info.kind === "MISSING_RET") &&
    info.blockStart !== undefined &&
    info.blockEnd !== undefined &&
    info.blockEnd > info.blockStart
  ) {
    let bestAddr = -1;
    let bestLine: number | null = null;
    for (const key of Object.keys(addressToLine)) {
      const addr = Number(key);
      if (addr >= info.blockStart && addr < info.blockEnd && addr > bestAddr) {
        bestAddr = addr;
        bestLine = addressToLine[addr];
      }
    }
    if (bestLine !== null) return bestLine;
  }

  if (addressToLine[info.pc] !== undefined) {
    return addressToLine[info.pc];
  }

  let bestAddr = -1;
  let bestLine: number | null = null;
  for (const key of Object.keys(addressToLine)) {
    const addr = Number(key);
    if (addr <= info.pc && info.pc - addr < 16 && addr > bestAddr) {
      bestAddr = addr;
      bestLine = addressToLine[addr];
    }
  }
  return bestLine;
}

const NULL_HINT =
  "The address is near 0 — this is a NULL pointer dereference. The register/variable used inside [ ] probably holds 0 or a plain number instead of an address.";
const PTR_HINT =
  "Make sure the address inside [ ] points to a label in .data/.bss or to the stack. Remember: `mov rax, var` loads the address, `mov rax, [var]` loads the value.";
const RET_HINT =
  "`ret` popped a bad return address — the stack is unbalanced. Make sure every `push` has a matching `pop` (and every `sub rsp` a matching `add rsp`) before `ret`.";
const JUMP_HINT =
  "A `jmp`/`call` target is not valid code. Check the register or memory operand used as the jump target.";

function hex(n: number | undefined): string {
  return "0x" + (n ?? 0).toString(16);
}

export function formatCpuFault(
  info: CpuFaultInfo,
  line: number | null
): string {
  const is32 = info.arch === "x86";
  const spName = is32 ? "ESP" : "RSP";
  const axName = is32 ? "eax" : "rax";
  const ioHeader = is32 ? "io.inc" : "io64.inc";
  const osHint = `Use ${ioHeader} macros (PRINT_STRING, GET_DEC, ...) or CEXTERN for I/O, and \`ret\` from CMAIN to exit.`;
  const bytes = info.memSize ?? 0;
  let title: string;
  let description: string;
  let hint: string | null = null;

  switch (info.kind) {
    case "READ_UNMAPPED": {
      const addr = info.memAddr ?? 0;
      title = "Segmentation fault (invalid memory read)";
      description =
        info.memAddr !== undefined
          ? `Tried to read ${bytes} byte(s) from address ${hex(addr)}, which is not mapped memory.`
          : "Tried to read from an invalid or unmapped memory address.";
      hint = info.memAddr !== undefined && addr < 0x1000 ? NULL_HINT : PTR_HINT;
      break;
    }
    case "WRITE_UNMAPPED": {
      const addr = info.memAddr ?? 0;
      title = "Segmentation fault (invalid memory write)";
      description =
        info.memAddr !== undefined
          ? `Tried to write ${bytes} byte(s) to address ${hex(addr)}, which is not mapped memory.`
          : "Tried to write to an invalid or unmapped memory address.";
      hint = info.memAddr !== undefined && addr < 0x1000 ? NULL_HINT : PTR_HINT;
      break;
    }
    case "STACK_OVERFLOW": {
      const stackMiB = MEM_SIZE / (1024 * 1024);
      title = "Stack overflow";
      description = `The stack grew past its ${stackMiB} MiB limit (${spName} = ${hex(info.rsp)}).`;
      hint =
        "This is usually caused by infinite or very deep recursion, or by `push` inside a loop without a matching `pop`.";
      break;
    }
    case "FETCH_UNMAPPED": {
      title = "Segmentation fault (jumped to invalid address)";
      description = `Execution jumped to ${hex(info.memAddr)}, which does not contain code.`;
      hint = info.isRet ? RET_HINT : JUMP_HINT;
      break;
    }
    case "FETCH_PROT": {
      title = "Segmentation fault (executed non-code memory)";
      description = `Execution jumped to ${hex(info.memAddr)}, which is in the data/stack region and is not executable.`;
      hint = info.isRet ? RET_HINT : JUMP_HINT;
      break;
    }
    case "READ_PROT": {
      title = "Memory protection violation";
      description = `Tried to read ${bytes} byte(s) at protected address ${hex(info.memAddr)}.`;
      hint = PTR_HINT;
      break;
    }
    case "WRITE_PROT": {
      title = "Memory protection violation";
      description = `Tried to write ${bytes} byte(s) at protected address ${hex(info.memAddr)}.`;
      hint = PTR_HINT;
      break;
    }
    case "INVALID_INSTRUCTION": {
      title = "Invalid instruction";
      description =
        "The CPU tried to execute bytes that are not a valid or supported x86-64 instruction (e.g. `ud2`, or data executed as code).";
      hint =
        "Make sure execution can't run into your data, and that every code path ends with `ret` or a jump.";
      break;
    }
    case "DIVIDE_ERROR": {
      title = "Division error (divide by zero or overflow)";
      description =
        "`div`/`idiv` faulted: the divisor is 0, or the quotient is too large for the destination register.";
      hint =
        "Check the divisor isn't 0. Before `div`, clear the upper half with `xor rdx, rdx`; before `idiv`, sign-extend with `cqo` (or `cdq` for 32-bit).";
      break;
    }
    case "INTERRUPT": {
      const intno = info.intno ?? 0;
      if (intno === 3) {
        title = "Breakpoint trap (int3)";
        description = "An `int3` instruction was executed.";
        hint = "Remove `int3` and use WebSASM's gutter breakpoints instead.";
      } else {
        title = `Unsupported interrupt (int 0x${intno.toString(16)})`;
        description =
          `WebSASM runs without an operating system, so Linux/DOS interrupts are not available (interrupt 0x80 is reserved for ${ioHeader} macros).`;
        hint = osHint;
      }
      break;
    }
    case "SYSCALL": {
      title = "Unsupported instruction: syscall";
      description =
        "WebSASM runs without an operating system, so Linux system calls are not available.";
      hint = osHint;
      break;
    }
    case "HALT": {
      title = "CPU halted (hlt)";
      description =
        "A `hlt` instruction stopped the CPU before the program returned from CMAIN.";
      hint =
        `End your program with \`ret\` from CMAIN (e.g. \`xor ${axName}, ${axName}\` then \`ret\`) instead of \`hlt\`.`;
      break;
    }
    case "MISSING_RET": {
      title = "Missing `ret` at end of CMAIN";
      description =
        "Execution reached the end of `section .text` without returning from `CMAIN`.";
      hint =
        `End your program with \`ret\` (e.g. \`xor ${axName}, ${axName}\` followed by \`ret\`), just like in SASM.`;
      break;
    }
    case "INSTRUCTION_LIMIT": {
      const limit = (info.instructionLimit ?? 0).toLocaleString("en-US");
      const growth = info.stackGrowthBytes ?? 0;
      title = "Possible infinite loop";
      description = `Execution stopped after ${limit} instructions without finishing.`;
      hint =
        growth > 65536
          ? `The stack grew by ${Math.round(growth / 1024)} KiB — this looks like infinite recursion (a function calling itself without a base case).`
          : "Check your loop's exit condition: make sure the counter changes every iteration and the cmp/jcc condition eventually becomes true.";
      break;
    }
    case "IO_ERROR": {
      const detail = info.detail ?? "I/O error.";
      title = "I/O error";
      description = detail;
      if (/end of input/i.test(detail)) {
        hint =
          "Your program asked for more input than was provided. Add values to the Input panel (separated by spaces or new lines).";
      } else if (/Invalid .*input/i.test(detail)) {
        hint =
          "Check that the Input panel value matches what the macro expects (GET_DEC needs a decimal number, GET_HEX a hex number).";
      }
      break;
    }
    case "UNKNOWN":
    default: {
      title = "CPU emulator error";
      description = info.detail ?? "Unknown error.";
      break;
    }
  }

  const header =
    line !== null
      ? `Runtime error at line ${line}: ${title}`
      : `Runtime error at address ${hex(info.pc)}: ${title}`;

  const lines = [header, `  ${description}`];
  if (hint) {
    lines.push(`  Hint: ${hint}`);
  }
  return lines.join("\n");
}
