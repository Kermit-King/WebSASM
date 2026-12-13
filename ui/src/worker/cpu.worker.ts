import { assembleSource } from "../engine/assembler";
import { CODE_ADDR, type WorkerCommand, type WorkerResponse } from "../engine/constants";
import { CpuEmulator } from "../engine/emulator";
import { buildLineToAddressMap, parseListing } from "../engine/listing";
import { parseMapFile, resolveEntryAndBounds } from "../engine/mapParser";
import {
  formatMemoryBytes,
  resolveWatchAddress,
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

function evaluateWatches(registers: Record<string, string>): WatchValue[] {
  if (!emulator.isReady()) return [];

  return watchRequests.map((req) => {
    const addr = resolveWatchAddress(req.expr, symbolMap, registers);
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
      if (req.format === "ascii") {
        // Read up to 64 bytes one-by-one until NUL so we never cross unmapped pages
        const buf: number[] = [];
        for (let i = 0; i < 64; i++) {
          const byte = emulator.readMemory(addr + i, 1)[0]!;
          buf.push(byte);
          if (byte === 0) break;
        }
        return {
          id: req.id,
          expr: req.expr,
          address: addrHex,
          value: formatMemoryBytes(new Uint8Array(buf), req.size, "ascii"),
        };
      }

      const bytes = emulator.readMemory(addr, req.size);
      return {
        id: req.id,
        expr: req.expr,
        address: addrHex,
        value: formatMemoryBytes(bytes, req.size, req.format),
      };
    } catch {
      return {
        id: req.id,
        expr: req.expr,
        address: addrHex,
        value: "",
        error: "Unmapped memory",
      };
    }
  });
}

function broadcastState(done: boolean, hitBreakpoint = false): void {
  const rip = emulator.getRip();
  const registers = emulator.getRegisters();
  postResponse({
    type: "STATE",
    registers,
    currentLine: addressToLine[rip] ?? null,
    done,
    hitBreakpoint,
    stack: emulator.readStack(8),
    watchValues: evaluateWatches(registers),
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

async function assembleAndLoad(source: string, stdin?: string): Promise<void> {
  const { bytes, listing, map } = await assembleSource(source);
  const mapInfo = parseMapFile(map);
  const { entryAddr, codeEndAddr, sectionStarts } = resolveEntryAndBounds(
    mapInfo,
    bytes.length,
    CODE_ADDR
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
      const { bytes } = await assembleSource(cmd.source);
      postResponse({ type: "BUILT", byteCount: bytes.length });
      return;
    }

    if (cmd.type === "BUILD_AND_RUN") {
      await assembleAndLoad(cmd.source, cmd.stdin);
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
      await assembleAndLoad(cmd.source, cmd.stdin);
      broadcastState(emulator.isDone());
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
    const message = err instanceof Error ? err.message : String(err);
    postResponse({ type: "ERROR", message });
  }
};
