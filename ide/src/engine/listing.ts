import { CODE_ADDR } from "./constants";

/**
 * Maps virtual instruction addresses to 1-based source line numbers in main.asm.
 * Macro/include expansions (`<N>`) are mapped back to their top-level call line,
 * and per-section listing offsets are resolved using `sectionStarts` from the map file.
 */
export function parseListing(
  listingText: string,
  baseAddr: number = CODE_ADDR,
  sectionStarts: Record<string, number> = {}
): Record<number, number> {
  const map: Record<number, number> = {};
  const lines = listingText.split(/\r?\n/);
  let lastTopLevelLine: number | null = null;
  let currentSection = ".text";

  for (const line of lines) {
    const instrMatch = line.match(
      /^\s*(\d+)\s+([0-9A-Fa-f]{8})\s+[0-9A-Fa-f]\S*(?:\s+(<\d+>))?/
    );

    if (instrMatch) {
      const lineNum = parseInt(instrMatch[1]!, 10);
      const offset = parseInt(instrMatch[2]!, 16);
      const isMacroOrInclude = Boolean(instrMatch[3]);
      const sectionBase = sectionStarts[currentSection] ?? baseAddr;

      if (!isMacroOrInclude) {
        lastTopLevelLine = lineNum;
        map[sectionBase + offset] = lineNum;
      } else if (lastTopLevelLine !== null) {
        map[sectionBase + offset] = lastTopLevelLine;
      }
      continue;
    }

    // Skip non-byte lines coming from %include or %macro expansions (`<1>`, `<2>`, ...)
    if (/^\s*\d+\s+<\d+>/.test(line)) {
      continue;
    }

    // Track section switches (e.g. `section .data`, `section .text`, `section .bss`)
    const sectionMatch = line.match(/^\s*(\d+)\s+(?:section|segment)\s+([^\s;]+)/i);
    if (sectionMatch) {
      lastTopLevelLine = parseInt(sectionMatch[1]!, 10);
      currentSection = sectionMatch[2]!.toLowerCase();
      continue;
    }

    // Track top-level main.asm lines (e.g. macro invocations, labels, directives)
    const topLevelMatch = line.match(/^\s*(\d+)\s+/);
    if (topLevelMatch) {
      lastTopLevelLine = parseInt(topLevelMatch[1]!, 10);
    }
  }

  return map;
}

/**
 * Inverts `addressToLine` to map each 1-based source line number to the
 * lowest (first) instruction address generated for that line.
 */
export function buildLineToAddressMap(
  addressToLine: Record<number, number>
): Record<number, number> {
  const lineToAddr: Record<number, number> = {};
  for (const [addrStr, line] of Object.entries(addressToLine)) {
    const addr = Number(addrStr);
    const existing = lineToAddr[line];
    if (existing === undefined || addr < existing) {
      lineToAddr[line] = addr;
    }
  }
  return lineToAddr;
}
