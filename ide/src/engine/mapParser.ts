import { CODE_ADDR } from "./constants";

export interface SectionInfo {
  name: string;
  vstart: number;
  start: number;
  stop: number;
  length: number;
  className: string;
}

export interface MapInfo {
  sections: Record<string, SectionInfo>;
  symbols: Record<string, number>;
  symbolSections: Record<string, string>;
}

/**
 * Parses NASM `-f bin` `[map all ...]` output to extract section virtual
 * start/stop bounds and symbol virtual addresses (e.g. `main`, `msg`, `buf`).
 */
export function parseMapFile(mapText: string): MapInfo {
  const sections: Record<string, SectionInfo> = {};
  const symbols: Record<string, number> = {};
  const symbolSections: Record<string, string> = {};

  const lines = mapText.split(/\r?\n/);
  let mode: "none" | "sections" | "symbols" = "none";
  let currentSymbolSection = ".text";

  for (const line of lines) {
    if (line.startsWith("-- Sections (summary)")) {
      mode = "sections";
      continue;
    }
    if (line.startsWith("-- Sections (detailed)")) {
      mode = "none";
      continue;
    }
    if (line.startsWith("-- Symbols")) {
      mode = "symbols";
      continue;
    }

    if (mode === "sections") {
      // Example:
      //           100000            100000            10005A  0000005A  progbits  .text
      const match = line.match(
        /^\s*([0-9A-Fa-f]+)\s+([0-9A-Fa-f]+)\s+([0-9A-Fa-f]+)\s+([0-9A-Fa-f]+)\s+(\S+)\s+(\S+)\s*$/
      );
      if (match) {
        const name = match[6]!;
        sections[name] = {
          name,
          vstart: parseInt(match[1]!, 16),
          start: parseInt(match[2]!, 16),
          stop: parseInt(match[3]!, 16),
          length: parseInt(match[4]!, 16),
          className: match[5]!,
        };
      }
      continue;
    }

    if (mode === "symbols") {
      const secHeader = line.match(/^----\s+Section\s+(\S+)\s+-+/);
      if (secHeader) {
        currentSymbolSection = secHeader[1]!;
        continue;
      }
      // Example:
      //           100000            100000  main
      const match = line.match(
        /^\s*([0-9A-Fa-f]+)\s+([0-9A-Fa-f]+)\s+(\S+)\s*$/
      );
      if (match && match[1] !== "Real") {
        const virtualAddr = parseInt(match[2]!, 16);
        const name = match[3]!;
        symbols[name] = virtualAddr;
        symbolSections[name] = currentSymbolSection;
      }
    }
  }

  return { sections, symbols, symbolSections };
}

export const GLOBAL_MARKER = "__WEBSASM_GLOBAL__";

/**
 * Extracts exported symbol names emitted by WebSASM's `global` prelude macro
 * from NASM's stderr stream.
 */
export function parseGlobalExports(stderrLines: string[]): Set<string> {
  const globals = new Set<string>();
  for (const line of stderrLines) {
    const match = line.match(
      /__WEBSASM_GLOBAL__\s+(.+?)(?:\s+\[-w[^\]]*\])?\s*$/
    );
    if (!match) continue;
    for (const part of match[1]!.split(",")) {
      const sym = part.trim().split(/[\s:]/)[0];
      if (sym) globals.add(sym);
    }
  }
  return globals;
}

/**
 * Enforces SASM/gcc-style entry point linking: `main` (or `CMAIN` via
 * `io64.inc`) must be both exported with `global` and defined as a label.
 */
export function validateEntryPoint(
  mapInfo: MapInfo,
  exportedGlobals: ReadonlySet<string>
): number {
  const hasGlobalMain = exportedGlobals.has("main");
  const mainAddr = mapInfo.symbols["main"];

  if (hasGlobalMain && mainAddr !== undefined) {
    return mainAddr;
  }

  if (!hasGlobalMain && mainAddr !== undefined) {
    throw new Error(
      "Linker error: undefined reference to 'main'\n" +
        "  The `CMAIN:` / `main:` label is defined, but it was not exported.\n" +
        "  Hint: Add `global CMAIN` (or `global main`) before `CMAIN:` in `section .text`."
    );
  }

  if (hasGlobalMain && mainAddr === undefined) {
    throw new Error(
      "Linker error: undefined reference to 'main'\n" +
        "  `global CMAIN` (or `global main`) was declared, but no `CMAIN:` / `main:` label was defined.\n" +
        "  Hint: Add a `CMAIN:` label in `section .text` where execution should start."
    );
  }

  if (exportedGlobals.has("CMAIN")) {
    throw new Error(
      "Linker error: undefined reference to 'main'\n" +
        '  `global CMAIN` was used without `%include "io64.inc"` (which defines `CMAIN` as `main`).\n' +
        '  Hint: Add `%include "io64.inc"` at the top of your file, or use `global main` with `main:`.'
    );
  }

  throw new Error(
    "Linker error: undefined reference to 'main'\n" +
      "  No `global CMAIN` declaration or `CMAIN:` entry point was found.\n" +
      "  Hint: Add `global CMAIN` and a `CMAIN:` label in `section .text`."
  );
}

/**
 * Resolves the program entry point (`CMAIN`/`main`/`_start` or `.text` start)
 * and the end address of executable code (`.text` stop or `baseAddr + bytesLength`).
 * When `exportedGlobals` is provided, strictly validates SASM `global CMAIN`/`main`.
 */
export function resolveEntryAndBounds(
  mapInfo: MapInfo,
  bytesLength: number,
  baseAddr: number = CODE_ADDR,
  exportedGlobals?: ReadonlySet<string>
): {
  entryAddr: number;
  codeEndAddr: number;
  sectionStarts: Record<string, number>;
} {
  const sectionStarts: Record<string, number> = {};
  for (const [name, sec] of Object.entries(mapInfo.sections)) {
    sectionStarts[name.toLowerCase()] = sec.vstart;
  }

  const textSection = mapInfo.sections[".text"];
  const entryAddr =
    exportedGlobals !== undefined
      ? validateEntryPoint(mapInfo, exportedGlobals)
      : (mapInfo.symbols["main"] ??
        mapInfo.symbols["CMAIN"] ??
        mapInfo.symbols["_start"] ??
        textSection?.vstart ??
        baseAddr);

  const codeEndAddr =
    textSection && textSection.length > 0
      ? textSection.stop
      : baseAddr + bytesLength;

  return { entryAddr, codeEndAddr, sectionStarts };
}
