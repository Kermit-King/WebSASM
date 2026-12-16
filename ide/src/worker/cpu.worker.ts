import { assembleSource } from "../engine/assembler";
import {
  CODE_ADDR,
  type ArchMode,
  type WorkerCommand,
  type WorkerResponse,
  type XmmRegisterEntry,
} from "../engine/constants";
import {
  CpuFault,
  formatCpuFault,
  resolveFaultLine,
} from "../engine/diagnostics";
import { CpuEmulator } from "../engine/emulator";
import { executeGdbCommand } from "../engine/gdb";
import { buildLineToAddressMap, parseListing } from "../engine/listing";
import {
  parseMapFile,
  resolveEntryAndBounds,
  validateEntryPoint,
} from "../engine/mapParser";
import {
  evaluateWatchRequest,
  type SymbolEntry,
  type WatchRequest,
  type WatchValue,
} from "../engine/memory";

const emulator = new CpuEmulator();
let addressToLine: Record<number, number> = {};
let lineToAddr: Record<number, number> = {};
let symbolMap: Record<string, number> = {};
let dataSymbols: SymbolEntry[] = [];
let breakpointLines: number[] = [];
let watchRequests: WatchRequest[] = [];

function postResponse(message: WorkerResponse): void {
  self.postMessage(message);
}

function evaluateWatches(
  registers: Record<string, string>,
  xmmRegisters: XmmRegisterEntry[]
): WatchValue[] {
  if (!emulator.isReady()) return [];
  const readMemory = (addr: number, length: number) =>
    emulator.readMemory(addr, length);
  const arch = emulator.getArch();
  return watchRequests.map((req) =>
    evaluateWatchRequest(
      req,
      symbolMap,
      registers,
      readMemory,
      xmmRegisters,
      arch
    )
  );
}

function broadcastState(done: boolean, hitBreakpoint = false): void {
  const rip = emulator.getRip();
  const registers = emulator.getRegisters();
  const xmmRegisters = emulator.getXmmRegisters();
  const fpuState = emulator.getFpuState();
  postResponse({
    type: "STATE",
    arch: emulator.getArch(),
    registers,
    xmmRegisters,
    fpuState,
    currentLine: addressToLine[rip] ?? null,
    done,
    hitBreakpoint,
    stack: emulator.readStack(8),
    watchValues: evaluateWatches(registers, xmmRegisters),
    symbols: dataSymbols,
  });
}

function resolveBreakpointAddresses(): Set<number> {
  const addrs = new Set<number>();
  for (const line of breakpointLines) {
    const addr = lineToAddr[line];
    if (addr !== undefined) {
      addrs.add(addr);
    }
  }
  return addrs;
}

async function assembleAndLoad(
  source: string,
  stdin?: string,
  arch: ArchMode = "x64"
): Promise<void> {
  const { bytes, listing, map, globals } = await assembleSource(source, arch);
  const mapInfo = parseMapFile(map);
  const { entryAddr, codeEndAddr, sectionStarts } = resolveEntryAndBounds(
    mapInfo,
    bytes.length,
    CODE_ADDR,
    globals
  );

  symbolMap = mapInfo.symbols;
  dataSymbols = Object.entries(mapInfo.symbols)
    .filter(([name]) => {
      const sec = (mapInfo.symbolSections[name] ?? "").toLowerCase();
      return !name.startsWith("..@") && sec !== ".text";
    })
    .map(([name, addr]) => ({
      name,
      address: "0x" + addr.toString(16),
      section: mapInfo.symbolSections[name] ?? ".data",
    }));

  addressToLine = parseListing(listing, CODE_ADDR, sectionStarts);
  lineToAddr = buildLineToAddressMap(addressToLine);
  await emulator.load(bytes, {
    stdin: stdin ?? "",
    arch,
    entryAddr,
    codeEndAddr,
    onStdout: (text) => postResponse({ type: "OUTPUT", text }),
  });
}

self.onmessage = async (event: MessageEvent<WorkerCommand>) => {
  const cmd = event.data;

  try {
    if (cmd.type === "SET_BREAKPOINTS") {
      breakpointLines = cmd.lines;
      return;
    }

    if (cmd.type === "SET_WATCHES") {
      watchRequests = cmd.watches;
      if (emulator.isReady() && !emulator.isDone()) {
        broadcastState(false);
      }
      return;
    }

    if (cmd.type === "BUILD") {
      const { bytes, map, globals } = await assembleSource(
        cmd.source,
        cmd.arch ?? "x64"
      );
      const mapInfo = parseMapFile(map);
      validateEntryPoint(mapInfo, globals);
      postResponse({ type: "BUILT", byteCount: bytes.length });
      return;
    }

    if (cmd.type === "BUILD_AND_RUN") {
      await assembleAndLoad(cmd.source, cmd.stdin, cmd.arch ?? "x64");
      const done = emulator.run();
      broadcastState(done);
      return;
    }

    if (cmd.type === "LOAD") {
      if (cmd.breakpoints) {
        breakpointLines = cmd.breakpoints;
      }
      if (cmd.watches) {
        watchRequests = cmd.watches;
      }
      await assembleAndLoad(cmd.source, cmd.stdin, cmd.arch ?? "x64");
      broadcastState(emulator.isDone());
      return;
    }

    if (cmd.type === "GDB_COMMAND") {
      const result = executeGdbCommand(cmd.command, {
        emulator,
        addressToLine,
        lineToAddr,
        symbolMap,
        breakpointLines,
        setBreakpointLines: (lines) => {
          breakpointLines = lines;
        },
        resolveBreakpointAddresses,
      });
      postResponse({
        type: "GDB_OUTPUT",
        command: cmd.command,
        output: result.output,
        isError: result.isError,
        breakpoints: result.breakpoints,
      });
      if (result.stateChanged) {
        broadcastState(result.done ?? emulator.isDone(), result.hitBreakpoint);
      }
      return;
    }

    if (!emulator.isReady()) return;

    if (cmd.type === "STEP_INTO") {
      const done = emulator.stepIntoLine(addressToLine);
      broadcastState(done);
    } else if (cmd.type === "STEP_OVER") {
      const done = emulator.stepOverLine(addressToLine);
      broadcastState(done);
    } else if (cmd.type === "CONTINUE") {
      const { done, hitBreakpoint } = emulator.continueToBreakpoint(
        resolveBreakpointAddresses()
      );
      broadcastState(done, hitBreakpoint);
    } else if (cmd.type === "RUN") {
      const done = emulator.run();
      broadcastState(done);
    }
  } catch (err: unknown) {
    if (err instanceof CpuFault) {
      const line = resolveFaultLine(err.info, addressToLine);
      try {
        emulator.dispose();
      } catch {
        // Ignore cleanup failure after a fatal emulator fault
      }
      postResponse({ type: "ERROR", message: formatCpuFault(err.info, line) });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    postResponse({ type: "ERROR", message });
  }
};
