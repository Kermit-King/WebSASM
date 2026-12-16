import type {
  StackSlot,
  SymbolEntry,
  WatchRequest,
  WatchValue,
} from "./memory";

export const CODE_ADDR = 0x100000;
export const STACK_ADDR = 0x700000;
export const HEAP_ADDR = 0x400000;
export const MEM_SIZE = 2 * 1024 * 1024;
export const HEAP_SIZE = 2 * 1024 * 1024;
export const LIBC_STUB_ADDR = CODE_ADDR + MEM_SIZE - 0x2000;
export const LIBC_STUB_STRIDE = 16;
export const WEBSASM_INT_LIBC = 0x82;
export const EXIT_SENTINEL_ADDR = CODE_ADDR + MEM_SIZE - 0x1000;
export const WEBSASM_INT_EXIT = 0xff;
export const STACK_GUARD_BYTES = 0x10000;
export const RUN_INSTRUCTION_LIMIT = 5_000_000;
export const STEP_LINE_INSTRUCTION_LIMIT = 10_000;

export function wasmAssetUrl(file: string): string {
  const base =
    typeof import.meta.env !== "undefined" ? import.meta.env.BASE_URL : "/";
  const normalized = base.endsWith("/") ? base : `${base}/`;
  return `${normalized}wasm/${file}`;
}

export type ArchMode = "x64" | "x86";

export interface XmmRegisterEntry {
  name: string;
  hex: string;
  f64: [string, string];
  f32: [string, string, string, string];
  i32: [number, number, number, number];
}

export interface FpuRegisterEntry {
  name: string;
  value: string;
  hex: string;
}

export interface FpuState {
  st: FpuRegisterEntry[];
  fpsw: string;
  fpcw: string;
  fptag: string;
  mxcsr: string;
}

export type WorkerCommand =
  | { type: "BUILD"; source: string; arch?: ArchMode }
  | { type: "BUILD_AND_RUN"; source: string; stdin?: string; arch?: ArchMode }
  | {
      type: "LOAD";
      source: string;
      stdin?: string;
      arch?: ArchMode;
      breakpoints?: number[];
      watches?: WatchRequest[];
    }
  | { type: "SET_BREAKPOINTS"; lines: number[] }
  | { type: "SET_WATCHES"; watches: WatchRequest[] }
  | { type: "STEP_INTO" }
  | { type: "STEP_OVER" }
  | { type: "CONTINUE" }
  | { type: "RUN" }
  | { type: "GDB_COMMAND"; command: string };

export type WorkerResponse =
  | {
      type: "BUILT";
      byteCount: number;
    }
  | {
      type: "STATE";
      arch: ArchMode;
      registers: Record<string, string>;
      xmmRegisters: XmmRegisterEntry[];
      fpuState: FpuState;
      currentLine: number | null;
      done: boolean;
      hitBreakpoint?: boolean;
      stack: StackSlot[];
      watchValues: WatchValue[];
      symbols: SymbolEntry[];
    }
  | {
      type: "OUTPUT";
      text: string;
    }
  | {
      type: "GDB_OUTPUT";
      command: string;
      output: string;
      isError?: boolean;
      breakpoints?: number[];
    }
  | {
      type: "ERROR";
      message: string;
    };
