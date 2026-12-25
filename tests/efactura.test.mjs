// node --test tests/efactura.test.mjs
// Proveedor EFACTURA: importe en letras, mensajes SOAP y lectura de respuestas, contra un servidor local que imita el servicio.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';

const ruta = ['../apps/api/dist/src/efactura.js', '../apps/api/dist/efactura.js'].map((r) => new URL(r, import.meta.url)).find((u) => existsSync(u));
const { montoEnLetras, emitirEfactura, bajaEfactura, leerRespuesta } = await import(ruta);

let srv, cfg, recibido, responde;
before(async () => {
  srv = createServer((q, r) => {
    let b = ''; q.on('data', (x) => { b += x; }).on('end', () => {
      const op = /<soap:Body><(\w+)/.exec(b)[1];
      recibido = { op, xml: b, accion: q.headers.soapaction };
      const t = responde(op);
      r.writeHead(t === null ? 500 : 200, { 'Content-Type': 'text/xml' }).end(t === null ? 'caído' : `<x><${op}Response><${op}Result>${t}</${op}Result></${op}Response></x>`);
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  cfg = { url: `http://127.0.0.1:${srv.address().port}/`, ambiente: 'PRUEBAS', rucPruebas: '', razonSocial: 'EMPRESA & CIA', nombreComercial: '', direccion: 'AV 1', ubigeo: '150101', departamento: 'LIMA', provincia: 'LIMA', distrito: 'LIMA', usuarioSol: 'USUARIO1', claveSol: 'NO-DEBE-SALIR' };
});
after(() => srv.close());
const emisor = { ruc: '20111111111', nombre: 'Empresa' };
const doc = (x = {}) => ({ tipo: 'BOLETA', serie: 'B001', numero: 7, fecha: '2026-12-24', clienteTipoDoc: '-', clienteNroDoc: '', clienteNombre: 'CLIENTES VARIOS', clienteDireccion: '', gravada: 100, exonerada: 0, inafecta: 0, igv: 18, igvTasa: 0.18, total: 118, motivo: '', refTipo: null, refSerie: null, refNumero: null, ...x });
const item = (x = {}) => ({ producto: 'Crema <A> & B', codigo: 'P1', cantidad: 2, precioConIgv: 60, descuento: 2, afectacion: '10', ...x });
const campo = (n) => new RegExp(`<${n}>([\\s\\S]*?)</${n}>`).exec(recibido.xml)?.[1];
const fila = (n) => [...campo(n).matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => m[1]);

test('importe en letras', () => {
  for (const [n, t] of [[0.5, 'CERO CON 50/100 SOLES'], [1, 'UNO CON 00/100 SOLES'], [21.1, 'VEINTIUNO CON 10/100 SOLES'], [100, 'CIEN CON 00/100 SOLES'], [131.07, 'CIENTO TREINTA Y UNO CON 07/100 SOLES'],
    [1000, 'MIL CON 00/100 SOLES'], [21516.99, 'VEINTIUN MIL QUINIENTOS DIECISEIS CON 99/100 SOLES'], [1000000, 'UN MILLON CON 00/100 SOLES'], [1.005 * 100, 'CIEN CON 50/100 SOLES']]) assert.equal(montoEnLetras(n), t);
});

test('boleta: datos, impuestos, texto escapado y respuesta aceptada', async () => {
  responde = () => 'Resultado EFACT: [Cod: IMA01] | La Boleta numero B001-7, ha sido aceptada | [IDComunicacion: 123] | [FN: x.pdf]';
  const r = await emitirEfactura(cfg, emisor, doc(), [item()]);
  assert.deepEqual([r.estado, r.codigo, r.mensaje], ['ACEPTADO', 'IMA01', 'La Boleta numero B001-7, ha sido aceptada']);
  assert.equal(recibido.op, 'procesarBoleta');
  assert.match(recibido.accion, /facturasunat\.com\/procesarBoleta"$/);
  assert.deepEqual(fila('items'), ['1', '2', '50', '59', '01', 'P1', 'Crema &lt;A&gt; &amp; B', 'NIU', '18', '10', '100', '0', '18', '', '0']);
  assert.deepEqual([campo('emisorNroDocumento'), campo('receptorNroDocumento'), campo('docTotalVenta'), campo('emisorNombreLegal')], ['20111111111', '00000000', '118', 'EMPRESA &amp; CIA']);
});

test('factura exonerada al contado; el RUC de pruebas solo vale en pruebas', async () => {
  responde = () => '[Cod: IMA02] | ERROR SUNAT 2800';
  const d = doc({ tipo: 'FACTURA', serie: 'F001', clienteTipoDoc: '6', clienteNroDoc: '20222222222', gravada: 0, exonerada: 20, igv: 0, igvTasa: 0, total: 20 });
  const r = await emitirEfactura({ ...cfg, rucPruebas: '20333333333' }, emisor, d, [item({ cantidad: 1, precioConIgv: 20, descuento: 0, afectacion: '20' })]);
  assert.deepEqual([r.estado, r.mensaje], ['RECHAZADO', 'ERROR SUNAT 2800']);
  assert.deepEqual([fila('items')[8], fila('items')[9], fila('formaPago')[0], campo('emisorNroDocumento')], ['0', '20', 'Contado', '20333333333']);
  await emitirEfactura({ ...cfg, rucPruebas: '20333333333', ambiente: 'PRODUCCION' }, emisor, d, [item()]);
  assert.equal(campo('emisorNroDocumento'), '20111111111');
});

test('nota de crédito: referencia y motivo', async () => {
  responde = () => '[Cod: IMA01] | aceptada';
  await emitirEfactura(cfg, emisor, doc({ tipo: 'NC_BOLETA', serie: 'BC01', motivo: '01 · Anulación de la operación: error', refTipo: '03', refSerie: 'B001', refNumero: 7 }), [item()]);
  assert.equal(recibido.op, 'procesarNotaCredito');
  assert.deepEqual(fila('discrepancias'), ['Anulación de la operación: error', 'B001-7', '01']);
  assert.deepEqual(fila('docRelacionados'), ['B001-7', '03']);
  assert.equal(fila('items').length, 13);
});

test('baja de factura: comunicación de baja', async () => {
  responde = () => '[Cod: IMA01] | Nro. de ticket generado: 1798180124710';
  const r = await bajaEfactura(cfg, emisor, doc({ tipo: 'FACTURA', serie: 'F001', motivo: 'Error en datos' }), '');
  assert.deepEqual([recibido.op, r.estado, r.ticket], ['procesarComunicacionBaja', 'PENDIENTE', '1798180124710']);
  assert.deepEqual(fila('bajas'), ['1', '01', 'F001', '7', 'Error en datos']);
});

test('baja de boleta: ticket y consulta; la clave SOL nunca sale por http', async () => {
  responde = () => '[Cod: IMA01] | El numero de ticket es: 202612240001';
  const r = await bajaEfactura(cfg, emisor, doc(), '');
  assert.deepEqual([r.estado, r.ticket, fila('resumenes')[6]], ['PENDIENTE', '202612240001', '3']);
  assert.doesNotMatch(recibido.xml, /NO-DEBE-SALIR|USUARIO1/);
  assert.equal((await bajaEfactura(cfg, emisor, doc(), r.ticket)).estado, 'ACEPTADO');
  assert.equal(campo('docNroTicket'), '202612240001');
});

test('lo que no se procesó queda pendiente, nunca aceptado', async () => {
  responde = () => null;
  assert.equal((await emitirEfactura(cfg, emisor, doc(), [item()])).estado, 'PENDIENTE');
  assert.equal(leerRespuesta('').estado, 'PENDIENTE');
  assert.equal(leerRespuesta('[Cod: IMAEX01] | La empresa no tiene acceso').estado, 'PENDIENTE');
  assert.equal(leerRespuesta('cualquier otra cosa').estado, 'RECHAZADO');
  assert.equal((await emitirEfactura({ ...cfg, ubigeo: '' }, emisor, doc(), [item()])).codigo, 'CONFIG');
});
