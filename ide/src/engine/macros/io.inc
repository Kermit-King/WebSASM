; ============================================================================
; WebSASM Clean-Room x86 (32-bit) I/O Macro Header (io.inc)
; ============================================================================
; Written from scratch for WebSASM's browser-based Unicorn 32-bit CPU emulator.
; Macros invoke a custom software interrupt (`int 0x80`) handled by Unicorn's
; `HOOK_INTR` in `ide/src/engine/io.ts`.
;
; Virtual I/O Trap ABI (32-bit):
;   Interrupt vector : 0x80
;   EAX              : WebSASM I/O opcode (see %define constants below)
;   EDI              : arg1 (value to print, or pointer to string/buffer)
;   ESI              : arg2 (operand size in bytes: 1, 2, 4, or maxsz)
;   Return (GET_*)   : EAX receives the parsed value / character from host JS
; ============================================================================

%if __BITS__ != 32
    %error "io.inc requires 32-bit mode (switch toolbar mode to x86, or include io64.inc for x64)"
%endif

; --- WebSASM Virtual I/O Opcodes (must match IO_SYSCALL in io.ts) -----------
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
;   %1 (size): 1, 2, or 4 bytes
;   %2 (data): immediate, register, variable/label, or memory expression
; ----------------------------------------------------------------------------
%macro PRINT_DEC 2
    %if %1 != 1 && %1 != 2 && %1 != 4
        %error "PRINT_DEC (x86): size must be 1, 2, or 4 bytes"
    %endif

    pushfd
    push eax
    push edi
    push esi

    %ifnum %2
        mov edi, %2
    %elifstr %2
        mov edi, %2
    %elif %1 == 1
        movsx edi, byte %2
    %elif %1 == 2
        movsx edi, word %2
    %elif %1 == 4
        mov edi, dword %2
    %endif

    mov esi, %1
    mov eax, SYS_PRINT_DEC
    int WEBSASM_INT_IO

    pop esi
    pop edi
    pop eax
    popfd
%endmacro

; ----------------------------------------------------------------------------
; PRINT_UDEC size, data
;   Prints an unsigned decimal integer.
;   %1 (size): 1, 2, or 4 bytes
; ----------------------------------------------------------------------------
%macro PRINT_UDEC 2
    %if %1 != 1 && %1 != 2 && %1 != 4
        %error "PRINT_UDEC (x86): size must be 1, 2, or 4 bytes"
    %endif

    pushfd
    push eax
    push edi
    push esi

    %ifnum %2
        mov edi, %2
    %elifstr %2
        mov edi, %2
    %elif %1 == 1
        movzx edi, byte %2
    %elif %1 == 2
        movzx edi, word %2
    %elif %1 == 4
        mov edi, dword %2
    %endif

    mov esi, %1
    mov eax, SYS_PRINT_UDEC
    int WEBSASM_INT_IO

    pop esi
    pop edi
    pop eax
    popfd
%endmacro

; ----------------------------------------------------------------------------
; PRINT_HEX size, data
;   Prints an integer in hexadecimal format.
;   %1 (size): 1, 2, or 4 bytes
; ----------------------------------------------------------------------------
%macro PRINT_HEX 2
    %if %1 != 1 && %1 != 2 && %1 != 4
        %error "PRINT_HEX (x86): size must be 1, 2, or 4 bytes"
    %endif

    pushfd
    push eax
    push edi
    push esi

    %ifnum %2
        mov edi, %2
    %elifstr %2
        mov edi, %2
    %elif %1 == 1
        movzx edi, byte %2
    %elif %1 == 2
        movzx edi, word %2
    %elif %1 == 4
        mov edi, dword %2
    %endif

    mov esi, %1
    mov eax, SYS_PRINT_HEX
    int WEBSASM_INT_IO

    pop esi
    pop edi
    pop eax
    popfd
%endmacro

; ----------------------------------------------------------------------------
; PRINT_CHAR ch
;   Prints a single ASCII character.
; ----------------------------------------------------------------------------
%macro PRINT_CHAR 1
    pushfd
    push eax
    push edi

    %ifnum %1
        mov edi, %1
    %elifstr %1
        mov edi, %1
    %else
        movzx edi, byte %1
    %endif

    mov eax, SYS_PRINT_CHAR
    int WEBSASM_INT_IO

    pop edi
    pop eax
    popfd
%endmacro

; ----------------------------------------------------------------------------
; PRINT_STRING data
;   Prints a null-terminated ASCII string (string literal or label/address).
; ----------------------------------------------------------------------------
%macro PRINT_STRING 1
    pushfd
    push eax
    push edi

    %ifstr %1
        jmp %%skip_data
    %%str:
        db %1, 0
    %%skip_data:
        mov edi, %%str
    %else
        mov edi, %1
    %endif

    mov eax, SYS_PRINT_STRING
    int WEBSASM_INT_IO

    pop edi
    pop eax
    popfd
%endmacro

; ----------------------------------------------------------------------------
; NEWLINE
;   Prints a newline character ('\n').
; ----------------------------------------------------------------------------
%macro NEWLINE 0
    pushfd
    push eax

    mov eax, SYS_NEWLINE
    int WEBSASM_INT_IO

    pop eax
    popfd
%endmacro

; ============================================================================
; INPUT MACROS
; ============================================================================

; Internal helper shared by GET_DEC, GET_UDEC, and GET_HEX (32-bit):
%macro _WEBSASM_GET_INT 3
    %if %2 != 1 && %2 != 2 && %2 != 4
        %error "GET_* (x86): size must be 1, 2, or 4 bytes"
    %endif
    %ifidni %3, esp
        %error "GET_*: cannot use esp as destination"
    %elifidni %3, sp
        %error "GET_*: cannot use sp as destination"
    %endif

    pushfd
    push eax
    push esi

    mov esi, %2
    mov eax, %1
    int WEBSASM_INT_IO

    ; Restore ESI before storing into %3 so `esi` or `[esi + offset]` works
    pop esi

    %ifidni %3, eax
        add esp, 4
    %elifidni %3, ax
        mov word [esp], ax
        pop eax
    %elifidni %3, al
        mov byte [esp], al
        pop eax
    %elifidni %3, ah
        mov byte [esp + 1], al
        pop eax
    %else
        %if %2 == 1
            mov byte %3, al
        %elif %2 == 2
            mov word %3, ax
        %elif %2 == 4
            mov dword %3, eax
        %endif
        pop eax
    %endif

    popfd
%endmacro

%macro GET_DEC 2
    _WEBSASM_GET_INT SYS_GET_DEC, %1, %2
%endmacro

%macro GET_UDEC 2
    _WEBSASM_GET_INT SYS_GET_UDEC, %1, %2
%endmacro

%macro GET_HEX 2
    _WEBSASM_GET_INT SYS_GET_HEX, %1, %2
%endmacro

; ----------------------------------------------------------------------------
; GET_CHAR data
;   Reads a single character from stdin and stores its ASCII byte in `data`.
; ----------------------------------------------------------------------------
%macro GET_CHAR 1
    %ifidni %1, esp
        %error "GET_CHAR: cannot use esp as destination"
    %elifidni %1, sp
        %error "GET_CHAR: cannot use sp as destination"
    %endif

    pushfd
    push eax

    mov eax, SYS_GET_CHAR
    int WEBSASM_INT_IO

    %ifidni %1, al
        mov byte [esp], al
        pop eax
    %elifidni %1, ah
        mov byte [esp + 1], al
        pop eax
    %elifidni %1, eax
        movzx eax, al
        add esp, 4
    %else
        mov byte %1, al
        pop eax
    %endif

    popfd
%endmacro

; ----------------------------------------------------------------------------
; GET_STRING data, maxsz
;   Reads up to (maxsz - 1) characters from stdin into buffer `data`,
;   followed by a null terminator (0x00).
; ----------------------------------------------------------------------------
%macro GET_STRING 2
    pushfd
    push eax
    push edi
    push esi

    mov edi, %1
    mov esi, %2
    mov eax, SYS_GET_STRING
    int WEBSASM_INT_IO

    pop esi
    pop edi
    pop eax
    popfd
%endmacro
