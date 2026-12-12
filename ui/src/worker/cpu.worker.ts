import MUnicorn from "@alexaltea/unicorn-js";

const CODE_ADDR = 0x100000;
const STACK_ADDR = 0x700000;
const MEM_SIZE = 2 * 1024 * 1024;

const IO64_INC = `
%macro ADD_VAL 2
    add %1, %2
%endmacro
`;

let uc: any = null;
let emu: any = null;
let codeLength = 0;
let addressToLine: Record<number, number> = {};

async function getNasmFactory(): Promise<any> {
    if ((self as any).createNasm) return (self as any).createNasm;

    const response = await fetch("/wasm/nasm.js");
    const scriptText = await response.text();

    (0, eval)(scriptText);
    return (self as any).createNasm;
}

function parseListing(listingText: string): Record<number, number> {
    const map: Record<number, number> = {};
    const lines = listingText.split('\n');
    let lastTopLevelLine: number | null = null;

    for (const line of lines) {
        const instrMatch = line.match(/^\s*(\d+)\s+([0-9A-Fa-f]{8})\s+([0-9A-Fa-f]+)(?:\s+(<\d+>))?/);

        if (instrMatch) {
            const lineNum = parseInt(instrMatch[1], 10);
            const offset = parseInt(instrMatch[2], 16);
            const isMacroOrInclude = Boolean(instrMatch[4]);

            if (!isMacroOrInclude) {
                lastTopLevelLine = lineNum;
                map[CODE_ADDR + offset] = lineNum;
            } else if (lastTopLevelLine !== null) {
                // Map macro-expanded instructions back to their call line in main.asm
                map[CODE_ADDR + offset] = lastTopLevelLine;
            }
            continue;
        }

        const topLevelMatch = line.match(/^\s*(\d+)\s+(?!<\d+>)/);
        if (topLevelMatch) {
            lastTopLevelLine = parseInt(topLevelMatch[1], 10);
        }
    }

    return map;
}

function getRegisters() {
    if(!emu || !uc) return {};
    const regs = [
        ["RAX", uc.X86_REG_RAX],
        ["RBX", uc.X86_REG_RBX],
        ["RCX", uc.X86_REG_RCX],
        ["RDX", uc.X86_REG_RDX],
        ["RSI", uc.X86_REG_RSI],
        ["RDI", uc.X86_REG_RDI],
        ["RSP", uc.X86_REG_RSP],
        ["RBP", uc.X86_REG_RBP],
        ["RIP", uc.X86_REG_RIP],
        ["EFLAGS", uc.X86_REG_EFLAGS],
    ] as const;

    const snapshot: Record<string, string> = {};
    for(const [name, id] of regs){
        const val = BigInt(emu.reg_read_i64(id));
        snapshot[name] = "0x" + BigInt.asUintN(64, val).toString(16).padStart(16, "0");
    }
    return snapshot;
}

function broadcastState(done: boolean){
    const rip = Number(emu.reg_read_i64(uc.X86_REG_RIP));
    self.postMessage({
        type:"STATE",
        registers: getRegisters(),
        currentLine: addressToLine[rip] ?? null,
        done,
    })
}

self.onmessage = async (event: MessageEvent) => {
    const { type, source } = event.data;

    try{
        if(type === "LOAD"){
            if(!uc) {
                uc = await MUnicorn({
                    locateFile: (file: string) => `/wasm/${file}`,
                });
            }
            
            if(emu){
                emu.close();
                emu = null
            }

            const createNasm = await getNasmFactory();
            const stderrLogs: string[] = [];

            const nasm = await createNasm({
                locateFile: (file: string) => `/wasm/${file}`,
                printErr: (line: string) => stderrLogs.push(line),
            });

            nasm.FS.writeFile("/io64.inc", IO64_INC);
            nasm.FS.writeFile("/main.asm", source);

            const exitCode = nasm.callMain([
                "-f", "bin",
                "-l", "/out.lst",
                "/main.asm",
                "-o", "/out.bin",
            ]);

            if (exitCode !== 0) {
                self.postMessage({ type: "ERROR", message: stderrLogs.join("\n") });
                return;
            }

            const bytes = nasm.FS.readFile("/out.bin") as Uint8Array;
            const listing = nasm.FS.readFile("/out.lst", { encoding: "utf8" }) as string;

            codeLength = bytes.length;
            addressToLine = parseListing(listing);

            emu = new uc.Unicorn(uc.ARCH_X86, uc.MODE_64);
            emu.mem_map(CODE_ADDR, MEM_SIZE, uc.PROT_ALL);
            emu.mem_map(STACK_ADDR, MEM_SIZE, uc.PROT_READ | uc.PROT_WRITE);
            emu.mem_write(CODE_ADDR, bytes);

            emu.reg_write_i64(uc.X86_REG_RSP, STACK_ADDR + MEM_SIZE - 0x1000);
            emu.reg_write_i64(uc.X86_REG_RIP, CODE_ADDR);

            broadcastState(codeLength === 0);
        }

        if (type === "STEP" && emu) {
            const rip = Number(emu.reg_read_i64(uc.X86_REG_RIP));
            const endAddr = CODE_ADDR + codeLength;

            if (rip < endAddr) {
                emu.emu_start(rip, endAddr, 0, 1);
            }

            const nextRip = Number(emu.reg_read_i64(uc.X86_REG_RIP));
            broadcastState(nextRip >= endAddr);
        }

        if (type === "RUN" && emu) {
            const rip = Number(emu.reg_read_i64(uc.X86_REG_RIP));
            const endAddr = CODE_ADDR + codeLength;

            if (rip < endAddr) {
                // Instruction cap prevents infinite loops from hanging the worker
                emu.emu_start(rip, endAddr, 0, 100_000);
            }
            broadcastState(true);
        }
    } catch (err: any) {
    self.postMessage({ type: "ERROR", message: err?.message ?? String(err) });
    }
};