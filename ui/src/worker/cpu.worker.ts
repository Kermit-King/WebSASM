import { assembleSource } from "../engine/assembler";
import { CODE_ADDR, type WorkerCommand, type WorkerResponse } from "../engine/constants";
import { CpuEmulator } from "../engine/emulator";
import { buildLineToAddressMap, parseListing } from "../engine/listing";
import { parseMapFile, resolveEntryAndBounds } from "../engine/mapParser";

const emulator = new CpuEmulator();
let addressToLine: Record<number, number> = {};
let lineToAddr: Record<number, number> = {};
let breakpointLines: number[] = [];

function postResponse(message: WorkerResponse): void {
  self.postMessage(message);
}

function broadcastState(done: boolean, hitBreakpoint = false): void {
  const rip = emulator.getRip();
  postResponse({
    type: "STATE",
    registers: emulator.getRegisters(),
    currentLine: addressToLine[rip] ?? null,
    done,
    hitBreakpoint,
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
