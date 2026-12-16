# WebSASM

A **100% client-side, zero-backend** browser-based x86-64 assembly IDE inspired by [SASM](https://dman95.github.io/SASM/english.html). Assemble, run, and step-debug NASM x86-64 programs directly in your browser using **NASM compiled to WebAssembly** and the **Unicorn CPU Emulator** inside a Web Worker.

**Live Demo:** [https://kermit-king.github.io/WebSASM/](https://kermit-king.github.io/WebSASM/)

![WebSASM interactive debugger with breakpoints, live x86-64 registers, and Memory & Watch](docs/screenshots/debugger.png)

*Interactive debugging in Light Mode — breakpoints, live 24-register inspection, and Memory & Watch.*

![WebSASM Dark Mode with friendly runtime crash diagnostics in the Build Log](docs/screenshots/diagnostics-dark.png)

*Dark Mode with friendly runtime crash diagnostics and hints in the Build Log.*

---

## Features

- **Zero-Backend Execution:** Both assembling (`nasm.wasm`) and x86-64 CPU emulation (`@alexaltea/unicorn-js`) run entirely inside a browser Web Worker—no servers, installs, or native toolchains required.
- **SASM-Compatible `io64.inc`:** Clean-room x86-64 macro library implementing SASM's standard I/O macros (`PRINT_*`, `GET_*`, `NEWLINE`, `CMAIN`) over a virtual `int 0x80` trap.
- **Interactive Debugger:**
  - **Build**, **Build & Run**, **Debug / Continue**, **Step Over**, **Step Into**, and **Stop**.
  - Clickable gutter breakpoints with source-line stepping across macro expansions.
  - **Registers Panel:** Live inspection of all 24 x86-64 registers (`RAX`–`R15`, `RIP`, `EFLAGS`, `CS`–`GS`) during debugging.
  - **Memory & Watch Panel:** Inspect variables, registers, expressions, and raw addresses in `Smart`, `Hex`, `Bin`, `Char`, `Int`, `UInt`, or `Float` formats across `d` / `w` / `b` / `q` widths, arrays, and pointer dereferencing (`Addr`).
- **Multi-Tab Workspace:** Dockable panels (`dockview-react`), Monaco Editor with NASM x86-64 syntax highlighting, double-click tab renaming, `.asm` import/export, persistent timestamped Build Log, and automatic `localStorage` saving.
- **Friendly Runtime Diagnostics:** Crashes (segfaults, divide-by-zero, stack overflow, bad `ret`, infinite loops, unsupported `syscall`/interrupts, missing input) are reported in the Build Log with the source line and a hint.
- **Themes:** Light mode by default with a dark mode toggle *(and a hidden classic theme if you're persistent)*.

---

## Supported `io64.inc` Macros

Include `%include "io64.inc"` at the top of your program (no `BITS 64` header required).

| Macro | Description |
| :--- | :--- |
| `PRINT_DEC size, data` | Print signed decimal integer (`size`: `1`, `2`, `4`, or `8` bytes) |
| `PRINT_UDEC size, data` | Print unsigned decimal integer |
| `PRINT_HEX size, data` | Print hexadecimal value |
| `PRINT_CHAR data` | Print a single ASCII character |
| `PRINT_STRING data` | Print a null-terminated string |
| `NEWLINE` | Print a newline (`\n`) |
| `GET_DEC size, data` | Read signed decimal integer from Input (`stdin`) |
| `GET_UDEC size, data` | Read unsigned decimal integer from Input |
| `GET_HEX size, data` | Read hexadecimal integer from Input |
| `GET_CHAR data` | Read a single character from Input |
| `GET_STRING data, maxsz` | Read a line/string up to `maxsz` bytes from Input |
| `CMAIN` | Entry-point label alias (`main`) |

> **Note:** `CEXTERN` / external libc calls are not supported in WebSASM's flat-binary browser sandbox.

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
        ├── engine/                # Decoupled assembler, Unicorn emulator, I/O, listing, map & memory watch
        │   └── macros/io64.inc    # Clean-room SASM I/O macro header
        ├── worker/cpu.worker.ts   # Web Worker hosting NASM + Unicorn
        ├── editor/nasmLanguage.ts # Monaco NASM x86-64 tokenizer & themes
        ├── context/CpuContext.tsx # Workspace state & persistence
        └── components/            # Toolbar, Editor, Console, Log, Registers & Memory panels
```

---

## Local Development

### Prerequisites
- Node.js 20+ and npm

### Install & Run
```bash
npm install
npm --prefix ide install
npm run dev
```

### Run Tests & Build
```bash
# Run engine unit tests
npm test

# Production build (output in ide/dist/)
npm run build

# Production build for a subpath (e.g., GitHub Pages)
VITE_BASE_URL=/WebSASM/ npm run build
```

---

## Architecture & Licensing

WebSASM's UI, emulator orchestration layer, and `io64.inc` macro header were written **clean-room from scratch** and are licensed under the [MIT License](LICENSE).

WebSASM bundles the following third-party open-source components at runtime:
- **NASM** (compiled to WebAssembly) — BSD-2-Clause License
- **Unicorn Engine** (`@alexaltea/unicorn-js`) — GPL-2.0 License
- **Monaco Editor** & **Dockview** — MIT License
