// Prueba de carga (informe §11: 30 usuarios simultáneos, < 2 s en el 95 % de las operaciones).
//   node tests/carga.mjs            (contra la API de pruebas; API=… para otra)
// No va en la suite: mide, no verifica datos. Cada «usuario» repite operaciones de mostrador durante DURACION segundos.
const B = process.env.API ?? 'http://127.0.0.1:3022/api/v1';
const USUARIOS = Number(process.env.USUARIOS ?? 30), DURACION = Number(process.env.DURACION ?? 30);
const login = async (u) => (await (await fetch(B + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: u, clave: 'dermofarm' }) })).json()).accessToken;
const OPS = [
  ['catálogo POS', '/pos/catalogo?q=cre'], ['buscar paciente', '/pacientes?q=ro'], ['preparaciones', '/preparaciones'],
  ['comprobantes', '/facturacion/comprobantes'], ['lotes por vencer', '/reportes/F-11'], ['reporte ventas', '/reportes/F-01'], ['dashboard', '/dashboard'],
];
// Usuarios con todos los permisos de estas pantallas (con otros roles, un 403 contaría como error).
const tokens = await Promise.all(['superadmin', 'lbermudez'].map(login));
const tiempos = new Map(OPS.map(([n]) => [n, []]));
let errores = 0;
const fin = Date.now() + DURACION * 1000;
await Promise.all(Array.from({ length: USUARIOS }, async (_, i) => {
  const t = tokens[i % tokens.length];
  while (Date.now() < fin) {
    const [nombre, ruta] = OPS[Math.floor(Math.random() * OPS.length)];
    const ini = performance.now();
    const r = await fetch(B + ruta, { headers: { Authorization: 'Bearer ' + t } }).catch(() => null);
    if (!r || r.status >= 400) errores++; // un 4xx también cuenta: una ruta mal escrita no debe medir 1 ms «exitoso»
    await r?.arrayBuffer().catch(() => null);
    tiempos.get(nombre).push(performance.now() - ini);
  }
}));
const p = (a, q) => a.length ? a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))] : 0;
const todos = [...tiempos.values()].flat();
console.log(`${USUARIOS} usuarios · ${DURACION} s · ${todos.length} peticiones · ${(todos.length / DURACION).toFixed(0)} por segundo · errores ${errores}`);
for (const [n, a] of tiempos) console.log(`  ${n.padEnd(17)} n=${String(a.length).padStart(5)}  p50 ${p(a, 0.5).toFixed(0).padStart(5)} ms  p95 ${p(a, 0.95).toFixed(0).padStart(5)} ms`);
const p95 = p(todos, 0.95);
console.log(`p95 global: ${p95.toFixed(0)} ms → ${p95 < 2000 && errores === 0 ? 'CUMPLE' : 'NO CUMPLE'} (meta < 2000 ms, sin errores)`);
process.exit(p95 < 2000 && errores === 0 ? 0 : 1);
