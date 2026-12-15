/// <reference types="vite/client" />

declare module "@alexaltea/unicorn-js" {
  const MUnicorn: (options?: Record<string, unknown>) => Promise<any>;
  export default MUnicorn;
}
