const MUnicorn = require("@alexaltea/unicorn-js");
const createNasm = require("./nasm.js");

const IO64_INC = `
  %macro ADD_VAL 2
    add %1, %2
  %endmacro
`;

const userCode = `
  BITS 64
  %include "io64.inc"

  mov rax, 10
  mov rbx, 10
  ADD_VAL rbx, rax
`;

async function assembleWithNasm(source: string): Promise<Uint8Array> {
  const stderrLogs: string[] = [];

  const nasm = await createNasm({
    printErr: (line: string) => stderrLogs.push(line),
  });

  nasm.FS.writeFile("/io64.inc", IO64_INC);
  nasm.FS.writeFile("/main.asm", source);

  const exitCode = nasm.callMain(["-f", "bin", "/main.asm", "-o", "/out.bin"]);

  if(exitCode !== 0){
    throw new Error(`NASM Build Failed:\n${stderrLogs.join("\n")}`);
  }

  return nasm.FS.readFile("/out.bin") as Uint8Array;
}

async function main(){
  const machineCode = await assembleWithNasm(userCode);
  console.log("Compiled machine bytes:", machineCode);

  const uc = await MUnicorn()
  const emu = new uc.Unicorn(uc.ARCH_X86, uc.MODE_64);
  const CODE_ADDR = 0x100000;

  try{
    emu.mem_map(CODE_ADDR, 2 * 1024 * 1024, uc.PROT_ALL);
    emu.mem_write(CODE_ADDR, machineCode);
    emu.emu_start(CODE_ADDR, CODE_ADDR + machineCode.length, 0, 0);
    console.log("Executed RAX =", emu.reg_read_i64(uc.X86_REG_RBX)); // Expected: 42
  } finally {
    emu.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

// const code = new Uint8Array([
//   0x48, 0xc7, 0xc0, 0x0a, 0x00, 0x00, 0x00, // mov rax, 10
//   0x50,                                     // push rax
//   0x48, 0xc7, 0xc0, 0x63, 0x00, 0x00, 0x00, // mov rax, 99
//   0x5b,                                     // pop rbx
// ]);

// const CODE_ADDR = 0x100000;
// const STACK_ADDR = 0x700000;
// const MEM_SIZE = 2 * 1024 * 1024;

// async function main() {
//   const uc = await MUnicorn();
//   const emu = new uc.Unicorn(uc.ARCH_X86, uc.MODE_64);

//   try {
//     emu.mem_map(CODE_ADDR, MEM_SIZE, uc.PROT_ALL);
//     emu.mem_map(STACK_ADDR, MEM_SIZE, uc.PROT_READ | uc.PROT_WRITE);

//     emu.mem_write(CODE_ADDR, code);
//     const initialRsp = STACK_ADDR + MEM_SIZE - 0x1000;
//     emu.reg_write_i64(uc.X86_REG_RSP, initialRsp);  

//     emu.hook_add(uc.HOOK_CODE, (_handle: unknown, address: number, size: number) => {
//       console.log(`Executing instruction at 0x${address.toString(16)} (${size} bytes)`);
//     });

//     function readRegisters() {
//       return {
//         RAX: emu.reg_read_i64(uc.X86_REG_RAX),
//         RBX: emu.reg_read_i64(uc.X86_REG_RBX),
//         RSP: "0x" + emu.reg_read_i64(uc.X86_REG_RSP).toString(16),
//         RIP: "0x" + emu.reg_read_i64(uc.X86_REG_RIP).toString(16),
//         EFLAGS: "0x" + emu.reg_read_i64(uc.X86_REG_EFLAGS).toString(16),
//       };
//     }

//     // Execute from CODE_ADDR until the end of the byte array
//     const endAddr = CODE_ADDR + code.length;
//     let stepCount = 1;

//     emu.reg_write_i64(uc.X86_REG_RIP, CODE_ADDR);

//     while (emu.reg_read_i64(uc.X86_REG_RIP) < endAddr) {
//       const currentRip = emu.reg_read_i64(uc.X86_REG_RIP);
//     // Passing count = 1 executes strictly a single instruction
//       emu.emu_start(currentRip, endAddr, 0, 1);

//       console.log(`After step ${stepCount++}:`, readRegisters());
//     }
//   } finally {
//     emu.close();
//   }
// }

// main().catch((err) => {
//   console.error(err);
//   process.exit(1);
// });