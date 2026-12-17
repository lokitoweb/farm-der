// Tipos mínimos de pg-copy-streams (lo único que usa src/padron.ts): COPY … FROM STDIN como flujo de escritura.
declare module 'pg-copy-streams' {
  import type { Writable } from 'node:stream';
  import type { Submittable } from 'pg';
  export function from(sql: string): Writable & Submittable;
}
