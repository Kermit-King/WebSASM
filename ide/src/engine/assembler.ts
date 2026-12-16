import { CODE_ADDR, wasmAssetUrl, type ArchMode } from "./constants";
import { generateLibcPrelude } from "./libc";
import io32Inc from "./macros/io.inc?raw";
import io64Inc from "./macros/io64.inc?raw";
import { GLOBAL_MARKER, parseGlobalExports } from "./mapParser";

export interface AssemblyResult {
  bytes: Uint8Array;
  listing: string;
  map: string;
  globals: Set<string>;
}

export function buildPrelude(arch: ArchMode = "x64"): string {
  return [
    arch === "x86" ? "BITS 32" : "BITS 64",
    `ORG 0x${CODE_ADDR.toString(16)}`,
    "[map all /out.map]",
    "[warning -pp-macro-redef-multi]",
    "%imacro global 1+",
    "  [warning push]",
    "  [warning +user]",
    `  %warning ${GLOBAL_MARKER} %1`,
    "  [warning pop]",
    "%endmacro",
    "[warning +pp-macro-redef-multi]",
    generateLibcPrelude(),
    "",
  ].join("\n");
}

async function getNasmFactory(): Promise<any> {
  const scope = globalThis as any;
  if (scope.createNasm) return scope.createNasm;

  const response = await fetch(wasmAssetUrl("nasm.js"));
  const scriptText = await response.text();

  (0, eval)(scriptText);
  return scope.createNasm;
}

/**
 * Assembles x86 or x86-64 NASM source into raw machine-code bytes, listing, and map.
 */
export async function assembleSource(
  source: string,
  arch: ArchMode = "x64"
): Promise<AssemblyResult> {
  const createNasm = await getNasmFactory();
  const stderrLogs: string[] = [];

  const nasm = await createNasm({
    locateFile: (file: string) => wasmAssetUrl(file),
    printErr: (line: string) => stderrLogs.push(line),
  });

  nasm.FS.writeFile("/prelude.inc", buildPrelude(arch));
  nasm.FS.writeFile("/io64.inc", io64Inc);
  nasm.FS.writeFile("/io.inc", io32Inc);
  nasm.FS.writeFile("/main.asm", source);

  const exitCode = nasm.callMain([
    "-f",
    "bin",
    "-p",
    "/prelude.inc",
    "-l",
    "/out.lst",
    "/main.asm",
    "-o",
    "/out.bin",
  ]);

  if (exitCode !== 0) {
    const errorLines = stderrLogs.filter((line) => !line.includes(GLOBAL_MARKER));
    throw new Error(errorLines.join("\n") || `NASM exited with code ${exitCode}`);
  }

  return {
    bytes: nasm.FS.readFile("/out.bin") as Uint8Array,
    listing: nasm.FS.readFile("/out.lst", { encoding: "utf8" }) as string,
    map: nasm.FS.readFile("/out.map", { encoding: "utf8" }) as string,
    globals: parseGlobalExports(stderrLogs),
  };
}
