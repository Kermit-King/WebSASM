import type { Monaco } from "@monaco-editor/react";

export const NASM_LANGUAGE_ID = "nasm";
export const WEBSASM_LIGHT_THEME_ID = "websasm-light";
export const WEBSASM_DARK_THEME_ID = "websasm-dark";
export const WEBSASM_HOTDOG_THEME_ID = "websasm-hotdog";
export const WEBSASM_THEME_ID = WEBSASM_DARK_THEME_ID;

export type AppTheme = "light" | "dark" | "hotdog";

export const MONACO_THEME_BY_APP_THEME: Record<AppTheme, string> = {
  light: WEBSASM_LIGHT_THEME_ID,
  dark: WEBSASM_DARK_THEME_ID,
  hotdog: WEBSASM_HOTDOG_THEME_ID,
};

let registered = false;

export function registerNasmLanguage(monaco: Monaco): void {
  if (registered) return;
  registered = true;

  monaco.languages.register({ id: NASM_LANGUAGE_ID });

  monaco.languages.setMonarchTokensProvider(NASM_LANGUAGE_ID, {
    ignoreCase: true,
    defaultToken: "",

    instructions: [
      "mov", "movsx", "movsxd", "movzx", "lea", "xchg", "bswap", "cbw", "cwde", "cdqe", "cwd", "cdq", "cqo",
      "add", "adc", "sub", "sbb", "mul", "imul", "div", "idiv", "inc", "dec", "neg",
      "and", "or", "xor", "not", "shl", "shr", "sal", "sar", "rol", "ror", "rcl", "rcr",
      "cmp", "test", "bt", "bts", "btr", "btc", "bsf", "bsr",
      "jmp", "je", "jne", "jz", "jnz", "jg", "jge", "jnle", "jnl", "jl", "jle", "jnge", "jng",
      "ja", "jae", "jnbe", "jnb", "jb", "jbe", "jnae", "jna", "jc", "jnc", "jo", "jno", "js", "jns", "jp", "jnp",
      "loop", "loope", "loopne", "jrcxz", "jecxz",
      "call", "ret", "leave", "enter", "push", "pop", "pushf", "popf", "pushfd", "popfd", "pushfq", "popfq",
      "nop", "int", "syscall", "sysret", "hlt", "cld", "std", "clc", "stc", "cmc",
      "movss", "movsd", "movaps", "movups", "movd", "movq", "addss", "addsd", "subss", "subsd",
      "mulss", "mulsd", "divss", "divsd", "sqrtss", "sqrtsd", "ucomiss", "ucomisd", "comiss", "comisd",
      "cvtsi2ss", "cvtsi2sd", "cvtss2si", "cvtsd2si", "cvtss2sd", "cvtsd2ss", "pxor", "xorps", "xorpd",
      "fld", "fld1", "fldz", "fldpi", "fst", "fstp", "fadd", "faddp", "fsub", "fsubp", "fmul", "fmulp",
      "fdiv", "fdivp", "fild", "fistp", "fcomi", "fcomip", "fsqrt", "fabs", "fchs",
      "rep", "repe", "repz", "repne", "repnz", "movsb", "movsw", "movsd", "movsq",
      "stosb", "stosw", "stosd", "stosq", "lodsb", "lodsw", "lodsd", "lodsq",
      "scasb", "scasw", "scasd", "scasq", "cmpsb", "cmpsw", "cmpsd", "cmpsq",
      "cmove", "cmovne", "cmovz", "cmovnz", "cmovg", "cmovge", "cmovl", "cmovle",
      "cmova", "cmovae", "cmovb", "cmovbe",
      "sete", "setne", "setz", "setnz", "setg", "setge", "setl", "setle",
      "seta", "setae", "setb", "setbe",
    ],

    registers: [
      "rax", "rbx", "rcx", "rdx", "rsi", "rdi", "rbp", "rsp", "rip", "rflags",
      "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15",
      "eax", "ebx", "ecx", "edx", "esi", "edi", "ebp", "esp", "eip", "eflags",
      "r8d", "r9d", "r10d", "r11d", "r12d", "r13d", "r14d", "r15d",
      "ax", "bx", "cx", "dx", "si", "di", "bp", "sp",
      "r8w", "r9w", "r10w", "r11w", "r12w", "r13w", "r14w", "r15w",
      "al", "bl", "cl", "dl", "ah", "bh", "ch", "dh", "sil", "dil", "bpl", "spl",
      "r8b", "r9b", "r10b", "r11b", "r12b", "r13b", "r14b", "r15b",
      "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7",
      "xmm8", "xmm9", "xmm10", "xmm11", "xmm12", "xmm13", "xmm14", "xmm15",
      "st0", "st1", "st2", "st3", "st4", "st5", "st6", "st7",
    ],

    directives: [
      "bits", "org", "section", "segment", "global", "extern", "equ", "times",
      "db", "dw", "dd", "dq", "dt", "do", "dy", "dz",
      "resb", "resw", "resd", "resq", "rest", "reso", "resy", "resz",
      "byte", "word", "dword", "qword", "tword", "oword", "yword", "zword",
      "rel", "abs", "short", "near", "far", "strict", "align", "default",
    ],

    ioMacros: [
      "print_dec", "print_udec", "print_hex", "print_char", "print_string", "newline",
      "get_dec", "get_udec", "get_hex", "get_char", "get_string",
      "cmain", "cextern", "add_val",
    ],

    tokenizer: {
      root: [
        [/;.*$/, "comment"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/'([^'\\]|\\.)*'/, "string"],
        [/%(?:include|define|undef|assign|macro|endmacro|if|elif|else|endif|ifnum|elifnum|ifstr|elifstr|ifid|elifid|ifidni|elifidni|error|warning|rep|endrep)\b/, "directive"],
        [/^\s*[A-Za-z_.?@][A-Za-z0-9_.?@$~]*:/, "label"],
        [/\b0[xX][0-9a-fA-F_]+\b/, "number.hex"],
        [/\b[0-9][0-9a-fA-F_]*[hH]\b/, "number.hex"],
        [/\b0[bB][01_]+\b/, "number.binary"],
        [/\b[0-9]+\b/, "number"],
        [
          /[A-Za-z_.?@][A-Za-z0-9_.?@$~]*/,
          {
            cases: {
              "@ioMacros": "macro",
              "@instructions": "instruction",
              "@registers": "register",
              "@directives": "directive",
              "@default": "identifier",
            },
          },
        ],
        [/[[\],+\-*:]/, "delimiter"],
      ],
    },
  });

  monaco.editor.defineTheme(WEBSASM_LIGHT_THEME_ID, {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "008000", fontStyle: "italic" },
      { token: "instruction", foreground: "0000FF", fontStyle: "bold" },
      { token: "register", foreground: "001080" },
      { token: "directive", foreground: "AF00DB" },
      { token: "macro", foreground: "008080", fontStyle: "bold" },
      { token: "label", foreground: "795E26", fontStyle: "bold" },
      { token: "string", foreground: "A31515" },
      { token: "number", foreground: "098658" },
      { token: "number.hex", foreground: "098658" },
      { token: "number.binary", foreground: "098658" },
      { token: "identifier", foreground: "1E293B" },
      { token: "delimiter", foreground: "475569" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editorLineNumber.foreground": "#64748b",
      "editorLineNumber.activeForeground": "#0f172a",
    },
  });

  monaco.editor.defineTheme(WEBSASM_DARK_THEME_ID, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "6A9955", fontStyle: "italic" },
      { token: "instruction", foreground: "569CD6", fontStyle: "bold" },
      { token: "register", foreground: "9CDCFE" },
      { token: "directive", foreground: "C586C0" },
      { token: "macro", foreground: "4EC9B0", fontStyle: "bold" },
      { token: "label", foreground: "DCDCAA", fontStyle: "bold" },
      { token: "string", foreground: "CE9178" },
      { token: "number", foreground: "B5CEA8" },
      { token: "number.hex", foreground: "B5CEA8" },
      { token: "number.binary", foreground: "B5CEA8" },
      { token: "identifier", foreground: "D4D4D4" },
      { token: "delimiter", foreground: "94A3B8" },
    ],
    colors: {
      "editor.background": "#0f172a",
      "editorLineNumber.foreground": "#64748b",
      "editorLineNumber.activeForeground": "#e2e8f0",
    },
  });

  monaco.editor.defineTheme(WEBSASM_HOTDOG_THEME_ID, {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "800000", fontStyle: "italic" },
      { token: "instruction", foreground: "FF0000", fontStyle: "bold" },
      { token: "register", foreground: "000000", fontStyle: "bold" },
      { token: "directive", foreground: "B30000", fontStyle: "bold" },
      { token: "macro", foreground: "CC0000", fontStyle: "bold underline" },
      { token: "label", foreground: "000000", fontStyle: "bold" },
      { token: "string", foreground: "990000" },
      { token: "number", foreground: "000000", fontStyle: "bold" },
      { token: "number.hex", foreground: "000000", fontStyle: "bold" },
      { token: "number.binary", foreground: "000000", fontStyle: "bold" },
      { token: "identifier", foreground: "000000" },
      { token: "delimiter", foreground: "FF0000" },
    ],
    colors: {
      "editor.background": "#ffff00",
      "editor.foreground": "#000000",
      "editor.lineHighlightBackground": "#ffea00",
      "editor.selectionBackground": "#ff000055",
      "editorLineNumber.foreground": "#800000",
      "editorLineNumber.activeForeground": "#ff0000",
      "editorGutter.background": "#ffea00",
    },
  });
}
