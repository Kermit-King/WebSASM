# WebSASM

A 100% client-side, zero-backend browser IDE for x86 and x86-64 NASM assembly inspired by [SASM](https://dman95.github.io/SASM/english.html). Assemble, run, and step-debug NASM programs directly in your browser using NASM compiled to WebAssembly and the Unicorn CPU Emulator inside a Web Worker.

**Live Demo:** [https://kermit-king.github.io/WebSASM/](https://kermit-king.github.io/WebSASM/)

![WebSASM interactive debugger with breakpoints, live x86-64 registers, and Memory & Watch](docs/screenshots/debugger.png)

*Interactive debugging in Light Mode with breakpoints, live register inspection, and Memory & Watch.*

![WebSASM Dark Mode with friendly runtime crash diagnostics in the Build Log](docs/screenshots/diagnostics-dark.png)

*Dark Mode with runtime crash diagnostics and hints in the Build Log.*

---

## Features

- **Zero-Backend Execution.** Both assembling (`nasm.wasm`) and CPU emulation (`@alexaltea/unicorn-js`) run inside a browser Web Worker. No servers, installs, or native toolchains are required.
- **64-bit (`x64`) and 32-bit (`x86`) NASM Modes.** Switch between `x64` (`io64.inc`) and `x86` (`io.inc`) directly in the toolbar. Other SASM assemblers (GAS, MASM, FASM) are out of scope.
- **Strict SASM Build Compatibility.** Enforces `global CMAIN` / `global main` entry-point linking in `section .text` and detects missing `ret` at the end of `CMAIN`.
- **Clean-Room `io64.inc` and `io.inc`.** Implements all 11 standard SASM I/O macros (`PRINT_*`, `GET_*`, `NEWLINE`) over a virtual `int 0x80` trap.
- **`CEXTERN` / `extern` C Standard Library Emulation.** Supports common C library calls (`printf`, `sprintf`, `snprintf`, `scanf`, `puts`, `putchar`, `getchar`, `malloc`, `calloc`, `realloc`, `free`, `memcpy`, `memmove`, `memset`, `memcmp`, `strlen`, `strcmp`, `strncmp`, `strcpy`, `strncpy`, `strcat`, `strchr`, `atoi`, `atol`, `abs`, `labs`, `exit`, `sqrt`, `pow`, `sin`, `cos`, `tan`, `fabs`, `floor`, `ceil`, `log`, `exp`) with System V AMD64 ABI (`x64`), cdecl ABI (`x86`), and a mapped 2 MiB heap.
- **Interactive Debugger.**
  - Build, Build & Run, Debug / Continue, Step Over, Step Into, and Stop.
  - Clickable gutter breakpoints with source-line stepping across macro expansions and `CEXTERN` calls.
  - **Registers Panel.** General registers (24 registers in `x64`, 16 registers in `x86`), **XMM** vector registers (`XMM0`–`XMM15` / `XMM0`–`XMM7` in `f64`, `f32`, `i32`, or `hex` plus `MXCSR`), and **FPU** x87 registers (`ST0`–`ST7`, `FPSW`, `FPCW`, `FPTAG`).
  - **Memory & Watch Panel.** Inspect variables, general registers, XMM registers, expressions, and heap or stack pointers in `Smart`, `Hex`, `Bin`, `Char`, `Int`, `UInt`, or `Float` formats across `d` / `w` / `b` / `q` widths, arrays, and pointer dereferencing (`Addr`).
  - **Debug Console (GDB).** Run GDB commands (`c`, `n`, `s`, `ni`, `si`, `b`, `d`, `i r`, `i v`, `i f`, `i b`, `p`, `x/...`, `set $reg = val`, `help`) with command history and live breakpoint/register sync.
- **Multi-Tab Workspace.** Dockable panels (`dockview-react`), Monaco Editor with NASM syntax highlighting, double-click tab renaming, `.asm` import/export, persistent timestamped Build Log, and automatic `localStorage` saving.
- **Runtime Crash Diagnostics.** Segfaults, divide-by-zero, stack overflow, missing `ret`, unbalanced `ret`, invalid instructions, `hlt`, `syscall`, unsupported interrupts, infinite loops, and missing input are reported in the Build Log with the source line and a hint.
- **Themes.** Light mode by default with a Dark mode toggle *(and a hidden classic theme if you click enough)*.

---

## Supported `io64.inc` / `io.inc` Macros

Include `%include "io64.inc"` in `x64` mode or `%include "io.inc"` in `x86` mode (no `BITS 64` or `BITS 32` header required).

| Macro | Description |
| :--- | :--- |
| `PRINT_DEC size, data` | Print signed decimal integer (`size`: `1`, `2`, `4`, or `8` in x64; `1`, `2`, `4` in x86) |
| `PRINT_UDEC size, data` | Print unsigned decimal integer |
| `PRINT_HEX size, data` | Print hexadecimal value |
| `PRINT_CHAR data` | Print a single ASCII character |
| `PRINT_STRING data` | Print a null-terminated string literal or label |
| `NEWLINE` | Print a newline (`\n`) |
| `GET_DEC size, data` | Read signed decimal integer from Input (`stdin`) |
| `GET_UDEC size, data` | Read unsigned decimal integer from Input |
| `GET_HEX size, data` | Read hexadecimal integer from Input |
| `GET_CHAR data` | Read a single character from Input |
| `GET_STRING data, maxsz` | Read a line up to `maxsz` bytes from Input |
| `CMAIN` | Entry-point label alias (`main`) |
| `CEXTERN sym, ...` | Declare emulated C standard library symbols (`extern`) |

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `F9` | Build & Run |
| `F5` | Debug / Continue |
| `F10` | Step Over |
| `F11` | Step Into |
| `Ctrl+S` / `Cmd+S` | Export active `.asm` file |

---

## Project Structure

```text
WebSASM/
├── .github/workflows/deploy.yml   # GitHub Pages CI/CD (tests + build + deploy)
├── package.json                   # Root scripts (dev, build, test)
└── ide/                           # WebSASM Vite + React + TypeScript app
    ├── public/wasm/               # NASM WebAssembly binary (nasm.js + nasm.wasm)
    └── src/
        ├── engine/                # Decoupled assembler, Unicorn emulator, I/O, libc, GDB, diagnostics, listing, map & memory watch
        │   └── macros/            # Clean-room io64.inc (x64) and io.inc (x86) headers
        ├── worker/cpu.worker.ts   # Web Worker hosting NASM + Unicorn
        ├── editor/nasmLanguage.ts # Monaco NASM tokenizer & themes
        ├── context/CpuContext.tsx # Workspace state & persistence
        └── components/            # Toolbar, Editor, Console, Log, GDB Console, Registers & Memory panels
```

---

## Local Development

### Prerequisites
- Node.js 20+ and npm

### Install and Run
```bash
npm install
npm --prefix ide install
npm run dev
```

### Run Tests and Build
```bash
# Run engine unit tests
npm test

# Production build (output in ide/dist/)
npm run build

# Production build for a subpath (e.g., GitHub Pages)
VITE_BASE_URL=/WebSASM/ npm run build
```

---

## Architecture and Licensing

WebSASM's UI, emulator orchestration layer, C stdlib shims, GDB command interpreter, and `io64.inc` / `io.inc` macro headers were written clean-room from scratch and are licensed under the [MIT License](LICENSE).

WebSASM bundles the following third-party open-source components at runtime:
- **NASM** (compiled to WebAssembly), BSD-2-Clause License
- **Unicorn Engine** (`@alexaltea/unicorn-js`), GPL-2.0 License
- **Monaco Editor** and **Dockview**, MIT License
