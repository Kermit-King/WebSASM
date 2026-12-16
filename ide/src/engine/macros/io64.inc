; ============================================================================
; WebSASM Clean-Room x86-64 I/O Macro Header (io64.inc)
; ============================================================================
; Written from scratch for WebSASM's browser-based Unicorn CPU emulator.
; Macros invoke a custom software interrupt (`int 0x80`) handled by Unicorn's
; `HOOK_INTR` in `ide/src/engine/io.ts`.
;
; Virtual I/O Trap ABI:
;   Interrupt vector : 0x80
;   RAX              : WebSASM I/O opcode (see %define constants below)
;   RDI              : arg1 (value to print, or pointer to string/buffer)
;   RSI              : arg2 (operand size in bytes: 1, 2, 4, 8, or maxsz)
;   Return (GET_*)   : RAX receives the parsed value / character from host JS
; ============================================================================

; --- WebSASM Virtual I/O Opcodes (must match IO_SYSCALL in io.ts) -----------
%if __BITS__ != 64
    %error "io64.inc requires 64-bit mode (switch toolbar mode to x64, or include io.inc for x86)"
%endif

%define WEBSASM_INT_IO        0x80

%define SYS_PRINT_DEC         1
%define SYS_PRINT_UDEC        2
%define SYS_PRINT_HEX         3
%define SYS_PRINT_CHAR        4
%define SYS_PRINT_STRING      5
%define SYS_NEWLINE           6

%define SYS_GET_DEC           10
%define SYS_GET_UDEC          11
%define SYS_GET_HEX           12
%define SYS_GET_CHAR          13
%define SYS_GET_STRING        14

; --- Entry-Point / Compatibility Helpers ------------------------------------
%define CMAIN main

%macro CEXTERN 1+
    extern %1
%endmacro

%macro ADD_VAL 2
    add %1, %2
%endmacro

; ============================================================================
; OUTPUT MACROS
; ============================================================================

; ----------------------------------------------------------------------------
; PRINT_DEC size, data
;   Prints a signed decimal integer.
;   %1 (size): 1, 2, 4, or 8 bytes
;   %2 (data): immediate, register, variable/label, or memory expression
; ----------------------------------------------------------------------------
%macro PRINT_DEC 2
    %if %1 != 1 && %1 != 2 && %1 != 4 && %1 != 8
        %error "PRINT_DEC: size must be 1, 2, 4, or 8 bytes"
    %endif

    pushfq
    push rax
    push rdi
    push rsi

    %ifnum %2
        mov rdi, %2                 ; numeric immediate (e.g. 42, -5)
    %elifstr %2
        mov rdi, %2                 ; character literal (e.g. 'A')
    %elif %1 == 1
        movsx rdi, byte %2          ; sign-extend 8-bit reg/mem -> 64-bit
    %elif %1 == 2
        movsx rdi, word %2          ; sign-extend 16-bit reg/mem -> 64-bit
    %elif %1 == 4
        movsxd rdi, dword %2        ; sign-extend 32-bit reg/mem -> 64-bit
    %elif %1 == 8
        mov rdi, qword %2           ; 64-bit reg/mem
    %endif

    mov rsi, %1
    mov rax, SYS_PRINT_DEC
    int WEBSASM_INT_IO

    pop rsi
    pop rdi
    pop rax
    popfq
%endmacro

; ----------------------------------------------------------------------------
; PRINT_UDEC size, data
;   Prints an unsigned decimal integer.
;   %1 (size): 1, 2, 4, or 8 bytes
;   %2 (data): immediate, register, variable/label, or memory expression
; ----------------------------------------------------------------------------
%macro PRINT_UDEC 2
    %if %1 != 1 && %1 != 2 && %1 != 4 && %1 != 8
        %error "PRINT_UDEC: size must be 1, 2, 4, or 8 bytes"
    %endif

    pushfq
    push rax
    push rdi
    push rsi

    %ifnum %2
        mov rdi, %2                 ; numeric immediate
    %elifstr %2
        mov rdi, %2                 ; character literal (e.g. 'A')
    %elif %1 == 1
        movzx rdi, byte %2          ; zero-extend 8-bit reg/mem -> 64-bit
    %elif %1 == 2
        movzx rdi, word %2          ; zero-extend 16-bit reg/mem -> 64-bit
    %elif %1 == 4
        mov edi, dword %2           ; zero-extend 32-bit reg/mem -> 64-bit
    %elif %1 == 8
        mov rdi, qword %2           ; 64-bit reg/mem
    %endif

    mov rsi, %1
    mov rax, SYS_PRINT_UDEC
    int WEBSASM_INT_IO

    pop rsi
    pop rdi
    pop rax
    popfq
%endmacro

; ----------------------------------------------------------------------------
; PRINT_HEX size, data
;   Prints an integer in hexadecimal format.
;   %1 (size): 1, 2, 4, or 8 bytes
;   %2 (data): immediate, register, variable/label, or memory expression
; ----------------------------------------------------------------------------
%macro PRINT_HEX 2
    %if %1 != 1 && %1 != 2 && %1 != 4 && %1 != 8
        %error "PRINT_HEX: size must be 1, 2, 4, or 8 bytes"
    %endif

    pushfq
    push rax
    push rdi
    push rsi

    %ifnum %2
        mov rdi, %2                 ; numeric immediate
    %elifstr %2
        mov rdi, %2                 ; character literal (e.g. 'A')
    %elif %1 == 1
        movzx rdi, byte %2          ; zero-extend 8-bit reg/mem -> 64-bit
    %elif %1 == 2
        movzx rdi, word %2          ; zero-extend 16-bit reg/mem -> 64-bit
    %elif %1 == 4
        mov edi, dword %2           ; zero-extend 32-bit reg/mem -> 64-bit
    %elif %1 == 8
        mov rdi, qword %2           ; 64-bit reg/mem
    %endif

    mov rsi, %1
    mov rax, SYS_PRINT_HEX
    int WEBSASM_INT_IO

    pop rsi
    pop rdi
    pop rax
    popfq
%endmacro

; ----------------------------------------------------------------------------
; PRINT_CHAR ch
;   Prints a single ASCII character.
;   %1 (ch): character literal ('A'), immediate (65), 8-bit register (al),
;            or 1-byte memory operand ([my_char])
; ----------------------------------------------------------------------------
%macro PRINT_CHAR 1
    pushfq
    push rax
    push rdi

    %ifnum %1
        mov rdi, %1
    %elifstr %1
        mov rdi, %1
    %else
        movzx rdi, byte %1
    %endif

    mov rax, SYS_PRINT_CHAR
    int WEBSASM_INT_IO

    pop rdi
    pop rax
    popfq
%endmacro

; ----------------------------------------------------------------------------
; PRINT_STRING data
;   Prints a null-terminated ASCII string.
;   %1 (data): either a string literal ("Hello, world!") OR a label/address
;              pointing to a null-terminated byte sequence in memory.
; ----------------------------------------------------------------------------
%macro PRINT_STRING 1
    pushfq
    push rax
    push rdi

    %ifstr %1
        jmp %%skip_data
    %%str:
        db %1, 0
    %%skip_data:
        lea rdi, [rel %%str]
    %else
        lea rdi, [rel %1]
    %endif

    mov rax, SYS_PRINT_STRING
    int WEBSASM_INT_IO

    pop rdi
    pop rax
    popfq
%endmacro

; ----------------------------------------------------------------------------
; NEWLINE
;   Prints a newline character ('\n'). Takes 0 arguments.
; ----------------------------------------------------------------------------
%macro NEWLINE 0
    pushfq
    push rax

    mov rax, SYS_NEWLINE
    int WEBSASM_INT_IO

    pop rax
    popfq
%endmacro

; ============================================================================
; INPUT MACROS
; ============================================================================

; Internal helper shared by GET_DEC, GET_UDEC, and GET_HEX:
;   %1 = opcode (SYS_GET_*)
;   %2 = size in bytes (1, 2, 4, or 8)
;   %3 = destination register (not rsp) or memory operand
%macro _WEBSASM_GET_INT 3
    %if %2 != 1 && %2 != 2 && %2 != 4 && %2 != 8
        %error "GET_*: size must be 1, 2, 4, or 8 bytes"
    %endif
    %ifidni %3, rsp
        %error "GET_*: cannot use rsp as destination"
    %elifidni %3, esp
        %error "GET_*: cannot use esp as destination"
    %elifidni %3, sp
        %error "GET_*: cannot use sp as destination"
    %elifidni %3, spl
        %error "GET_*: cannot use spl as destination"
    %endif

    pushfq
    push rax
    push rsi

    mov rsi, %2
    mov rax, %1
    int WEBSASM_INT_IO

    ; Restore RSI before storing into %3 so `rsi` or `[rsi + offset]` works
    pop rsi

    %ifidni %3, rax
        add rsp, 8                  ; keep new RAX, discard saved RAX on stack
    %elifidni %3, eax
        mov eax, eax                ; zero-extend 32-bit result into RAX
        add rsp, 8                  ; discard saved RAX on stack
    %elifidni %3, ax
        mov word [rsp], ax          ; patch low 16 bits of saved RAX
        pop rax                     ; restore upper 48 bits + new AX
    %elifidni %3, al
        mov byte [rsp], al          ; patch low 8 bits of saved RAX
        pop rax                     ; restore upper 56 bits + new AL
    %elifidni %3, ah
        mov byte [rsp + 1], al      ; patch bits 8..15 of saved RAX
        pop rax                     ; restore other bits + new AH
    %else
        %if %2 == 1
            mov byte %3, al
        %elif %2 == 2
            mov word %3, ax
        %elif %2 == 4
            mov dword %3, eax
        %elif %2 == 8
            mov qword %3, rax
        %endif
        pop rax                     ; restore caller's RAX
    %endif

    popfq
%endmacro

; ----------------------------------------------------------------------------
; GET_DEC size, data
;   Reads a signed decimal integer from stdin and stores it in `data`.
; ----------------------------------------------------------------------------
%macro GET_DEC 2
    _WEBSASM_GET_INT SYS_GET_DEC, %1, %2
%endmacro

; ----------------------------------------------------------------------------
; GET_UDEC size, data
;   Reads an unsigned decimal integer from stdin and stores it in `data`.
; ----------------------------------------------------------------------------
%macro GET_UDEC 2
    _WEBSASM_GET_INT SYS_GET_UDEC, %1, %2
%endmacro

; ----------------------------------------------------------------------------
; GET_HEX size, data
;   Reads a hexadecimal integer (with or without 0x prefix) into `data`.
; ----------------------------------------------------------------------------
%macro GET_HEX 2
    _WEBSASM_GET_INT SYS_GET_HEX, %1, %2
%endmacro

; ----------------------------------------------------------------------------
; GET_CHAR data
;   Reads a single character from stdin and stores its ASCII byte in `data`.
;   %1 (data): 8-bit register or 1-byte memory operand
; ----------------------------------------------------------------------------
%macro GET_CHAR 1
    %ifidni %1, rsp
        %error "GET_CHAR: cannot use rsp as destination"
    %elifidni %1, esp
        %error "GET_CHAR: cannot use esp as destination"
    %elifidni %1, sp
        %error "GET_CHAR: cannot use sp as destination"
    %elifidni %1, spl
        %error "GET_CHAR: cannot use spl as destination"
    %endif

    pushfq
    push rax

    mov rax, SYS_GET_CHAR
    int WEBSASM_INT_IO

    %ifidni %1, al
        mov byte [rsp], al          ; patch low 8 bits of saved RAX
        pop rax                     ; restore upper 56 bits + new AL
    %elifidni %1, ah
        mov byte [rsp + 1], al      ; patch bits 8..15 of saved RAX
        pop rax                     ; restore other bits + new AH
    %elifidni %1, rax
        movzx rax, al               ; zero-extend char into RAX
        add rsp, 8
    %else
        mov byte %1, al
        pop rax
    %endif

    popfq
%endmacro

; ----------------------------------------------------------------------------
; GET_STRING data, maxsz
;   Reads up to (maxsz - 1) characters from stdin into buffer `data`,
;   followed by a null terminator (0x00).
;   %1 (data):  destination buffer label
;   %2 (maxsz): maximum buffer size in bytes (including null terminator)
; ----------------------------------------------------------------------------
%macro GET_STRING 2
    pushfq
    push rax
    push rdi
    push rsi

    mov rsi, %2
    lea rdi, [rel %1]
    mov rax, SYS_GET_STRING
    int WEBSASM_INT_IO

    pop rsi
    pop rdi
    pop rax
    popfq
%endmacro
