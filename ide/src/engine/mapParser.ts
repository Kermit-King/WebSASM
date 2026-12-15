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

/**
 * Resolves the program entry point (`CMAIN`/`main`/`_start` or `.text` start)
 * and the end address of executable code (`.text` stop or `baseAddr + bytesLength`).
 */
export function resolveEntryAndBounds(
  mapInfo: MapInfo,
  bytesLength: number,
  baseAddr: number = CODE_ADDR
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
    mapInfo.symbols["main"] ??
    mapInfo.symbols["CMAIN"] ??
    mapInfo.symbols["_start"] ??
    textSection?.vstart ??
    baseAddr;

  const codeEndAddr =
    textSection && textSection.length > 0
      ? textSection.stop
      : baseAddr + bytesLength;

  return { entryAddr, codeEndAddr, sectionStarts };
}
