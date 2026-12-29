// node --test tests/correo.test.mjs  (API en 127.0.0.1:3021 con la semilla)
// Recuperar contraseña de punta a punta con un servidor de correo falso: plantillas, código, avisos y permisos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const sufijo = randomUUID().slice(0, 6), tokens = {};
const token = async (u) => tokens[u] ??= (await (await fetch(B + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: u, clave: 'dermofarm' }) })).json()).accessToken;
const pedir = async (quien, metodo, ruta, body) => { const r = await fetch(B + ruta, { method: metodo, headers: { Authorization: `Bearer ${await token(quien)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, b: await r.json().catch(() => null) }; };
const ok = async (...a) => { const r = await pedir(...a); assert.ok(r.s < 300, `${a[1]} ${a[2]} → ${r.s} ${JSON.stringify(r.b)}`); return r.b; };
const falla = async (estado, ...a) => assert.equal((await pedir(...a)).s, estado, `${a[1]} ${a[2]}`);

let original, cfg;
before(async () => { original = sql("SELECT json_agg(json_build_object('clave', clave, 'valor', valor)) FROM core.configuracion"); cfg = await ok('superadmin', 'GET', '/sistema/config'); });
after(() => sql(`UPDATE core.configuracion c SET valor = x.valor FROM json_to_recordset('${original.replace(/'/g, "''")}') AS x(clave text, valor jsonb) WHERE c.clave = x.clave`));

/** Servidor SMTP mínimo que solo recibe: comprueba a quién y qué llega de verdad. */
function smtp() {
  const correos = [];
  const s = createServer((c) => {
    let datos = false, buf = '', m = { para: [], cuerpo: '' };
    c.on('error', () => {}); c.write('220 qa\r\n');
    c.on('data', (b) => { buf += b; let i; while ((i = buf.indexOf('\r\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 2);
      if (datos) { if (l === '.') { datos = false; correos.push(m); m = { para: [], cuerpo: '' }; c.write('250 ok\r\n'); } else m.cuerpo += l + '\n'; continue; }
      const v = l.slice(0, 4).toUpperCase();
      if (v === 'RCPT') m.para.push(/<(.+)>/.exec(l)[1]);
      if (v === 'DATA') { datos = true; c.write('354 va\r\n'); } else if (v === 'QUIT') { c.write('221 chau\r\n'); c.end(); } else c.write('250 ok\r\n');
    } });
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r({ correos, puerto: s.address().port, cerrar: () => s.close() })));
}
/** El correo decodificado: las líneas largas llegan partidas o en base64. */
const texto = (m) => [m.cuerpo.replace(/=\n/g, ''), ...[...m.cuerpo.matchAll(/(?:[A-Za-z0-9+/=]{20,}\n?)+/g)].map((x) => Buffer.from(x[0], 'base64').toString())].join('\n');
const espera = async (fn) => { for (let i = 0; i < 40; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 150)); } assert.fail('no llegó a tiempo'); };

test('correo administrable: plantillas propias, vista previa segura, ayuda al administrador, correo del usuario y aviso de cambio', async () => {
  const buzon = await smtp(), u = `pla${sufijo.toLowerCase()}`, original = cfg.plantillas;
  const anonimo = async (ruta, body) => { const r = await fetch(B + ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, await r.json()]; };
  try {
    const { id } = await ok('superadmin', 'POST', '/usuarios', { nombre: 'Plantilla Prueba', usuario: u, clave: 'Primera-clave-1', rol: 'VENDEDOR' });
    const pidio = () => Number(sql(`SELECT count(*) FROM core.notificacion WHERE tipo = 'CLAVE' AND cuerpo LIKE '%@${u}.%' AND usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'superadmin')`));

    // Correo apagado: misma respuesta exista o no la cuenta, y el administrador recibe un solo aviso.
    await ok('superadmin', 'PUT', '/sistema/config/correo', { ...cfg.correo, habilitado: false });
    const a = await anonimo('/auth/recuperar', { identificador: u });
    assert.deepEqual(a, await anonimo('/auth/recuperar', { identificador: 'nadie-qa' })); assert.equal(a[1].porCorreo, false);
    await espera(() => pidio() === 1);
    assert.ok((await ok('superadmin', 'GET', '/sistema/correo/estado')).sinCorreo.includes('Plantilla Prueba'));
    await falla(422, 'superadmin', 'PUT', '/sistema/config/correo', { ...cfg.correo, habilitado: true, host: '', remitente: '' });

    // El correo de la cuenta se guarda desde Usuarios, sin repetirse; el propio no se cambia por ahí.
    await ok('superadmin', 'PATCH', `/usuarios/${id}`, { nombre: 'Plantilla Prueba', usuario: u, email: `${u}@QA.test` });
    assert.equal(sql(`SELECT email FROM core.usuario WHERE id = '${id}'`), `${u}@qa.test`);
    await falla(409, 'superadmin', 'POST', '/usuarios', { nombre: 'Otro Más', usuario: `${u}x`, clave: 'Primera-clave-1', rol: 'VENDEDOR', email: `${u}@qa.test` });
    const [yoId, yoNombre] = sql("SELECT id || '|' || nombre FROM core.usuario WHERE usuario = 'superadmin'").split('|');
    await falla(409, 'superadmin', 'PATCH', `/usuarios/${yoId}`, { nombre: yoNombre, usuario: 'superadmin', email: 'robado@qa.test' });

    // Plantilla propia: rige en el correo real y el código sigue saliendo aunque el texto no lo mencione.
    await ok('superadmin', 'PUT', '/sistema/config/correo', { ...cfg.correo, habilitado: true, host: '127.0.0.1', puerto: buzon.puerto, seguro: false, usuario: '', clave: '', remitente: 'sistema@qa.test' });
    const mia = { asunto: 'Clave QA', titulo: 'Titulo QA', mensaje: 'Estimado {nombre}, tienes {minutos} minutos <b>x</b>', pie: 'Pie QA' };
    await falla(422, 'superadmin', 'PUT', '/sistema/config/plantillas', { ...original, vigenciaMin: 0 });
    await falla(422, 'superadmin', 'PUT', '/sistema/config/plantillas', { ...original, RECUPERACION: { ...mia, mensaje: '' } });
    await ok('superadmin', 'PUT', '/sistema/config/plantillas', { ...original, vigenciaMin: 20, RECUPERACION: mia });
    const v = await ok('superadmin', 'POST', '/sistema/correo/vista', { tipo: 'RECUPERACION', plantilla: mia, minutos: 20 });
    assert.ok(v.html.includes('20 minutos &lt;b&gt;x&lt;/b&gt;') && !v.html.includes('<b>x</b>'), 'el texto se escapa');
    for (const r of [['GET', '/sistema/correo/estado'], ['POST', '/sistema/correo/vista'], ['POST', '/sistema/correo/probar'], ['PUT', '/sistema/config/plantillas']]) await falla(403, 'cmedina', r[0], r[1], r[0] === 'GET' ? undefined : {});
    assert.equal((await anonimo('/auth/recuperar', { identificador: `${u}@qa.test` }))[1].porCorreo, true);
    await espera(() => buzon.correos.some((m) => m.para.includes(`${u}@qa.test`)));
    const m = buzon.correos.find((x) => x.para.includes(`${u}@qa.test`)), t = texto(m);
    assert.ok(/Subject: Clave QA/.test(m.cuerpo) && t.includes('Estimado Plantilla, tienes 20 minutos') && t.includes('Pie QA'), 'usa la plantilla');
    const fila = sql(`SELECT codigo_hash || '|' || round(extract(epoch FROM expira_en - creado_en) / 60) FROM core.recuperacion WHERE usuario_id = '${id}' AND usado_en IS NULL`).split('|');
    assert.equal(fila[1], '20', 'vence según lo configurado');
    const codigo = t.match(/(?<![#\d])\d{6}(?!\d)/g).find((c) => createHash('sha256').update(c).digest('hex') === fila[0]); assert.ok(codigo);
    assert.equal((await anonimo('/auth/restablecer', { identificador: u, codigo, nueva: 'Segunda-clave-2' }))[0], 200);
    await espera(() => buzon.correos.filter((x) => x.para.includes(`${u}@qa.test`)).length === 2); // aviso de seguridad
    await ok('superadmin', 'PATCH', `/usuarios/${id}/clave`, { clave: 'Tercera-clave-3' });
    await espera(() => buzon.correos.filter((x) => x.para.includes(`${u}@qa.test`)).length === 3);
    assert.equal((await ok('superadmin', 'POST', '/sistema/correo/probar', { para: 'prueba@qa.test', tipo: 'CLAVE_CAMBIADA' })).para, 'prueba@qa.test');
    assert.ok(buzon.correos.some((x) => x.para.includes('prueba@qa.test')));

    // Si el envío falla, consta en la administración en vez de perderse.
    await ok('superadmin', 'PUT', '/sistema/config/correo', { ...cfg.correo, habilitado: true, host: '127.0.0.1', puerto: 9, seguro: false, usuario: '', clave: '', remitente: 'sistema@qa.test' });
    await anonimo('/auth/recuperar', { identificador: u });
    await espera(async () => (await ok('superadmin', 'GET', '/sistema/correo/estado')).fallo?.error.includes('No se pudo conectar'));
  } finally { buzon.cerrar(); }
});
