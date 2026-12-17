import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { q } from '../db.js';
import { autenticar, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { fechaExtracto, montoExtracto } from './gestion.js';

/**
 * Fase 6 · Migración de datos (RF-34): pacientes, médicos, productos, insumos y fórmulas desde la plantilla Excel.
 * «catalogo» acepta la hoja del ingeniero tal cual (CODIGO, PRODUCTO, PRECIO, APLICACIÓN, TIPO INSUMO, maneja stock):
 * PRODUCTOS TERMINADOS van a Productos; SUSTANCIA, BASE y ENVASE a Insumos.
 * Cada fila pasa por el MISMO endpoint del alta manual (app.inject con el token de quien importa): misma
 * validación, cifrado de datos de salud, permisos, auditoría y control de duplicados. Aquí solo se traducen
 * los encabezados de la plantilla al cuerpo del endpoint. El stock inicial usa /inventario/inicial.
 */
type Fila = Record<string, unknown>;
const clave = (s: string) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
const leer = (f: Fila) => { const m = new Map(Object.entries(f).map(([k, v]) => [clave(k), v])); return (...n: string[]) => { for (const x of n) { const v = m.get(clave(x)); if (v !== undefined && v !== null && String(v).trim() !== '') return v; } return undefined; }; };
const txt = (v: unknown) => (v === undefined ? undefined : String(v).trim());
const si = (v: unknown) => (v === undefined ? undefined : /^(s[ií]|x|true|1|verdadero|yes)$/i.test(String(v).trim()));
const numero = (v: unknown) => (v === undefined ? undefined : montoExtracto(v) ?? undefined);
const fecha = (v: unknown) => (v === undefined ? undefined : fechaExtracto(v) ?? String(v));

/** Encabezado de la plantilla → cuerpo del alta manual. Ver docs/MIGRACION.md. */
async function cuerpos(entidad: string, filas: Fila[]): Promise<Array<{ fila: number; nombre: string; ruta: string; cuerpo: unknown } | { fila: number; nombre: string; error: string }>> {
  if (entidad === 'pacientes') return filas.map((f, i) => { const c = leer(f); return { fila: i + 2, nombre: `${txt(c('apellidos')) ?? ''} ${txt(c('nombres')) ?? ''}`.trim(), ruta: '/pacientes', cuerpo: {
    tipoDoc: (txt(c('tipo doc', 'tipo documento', 'tipodoc')) ?? 'DNI').toUpperCase().replace('SIN DOC', 'SIN_DOC'), nroDoc: txt(c('nro doc', 'numero documento', 'documento', 'dni')) ?? '',
    nombres: txt(c('nombres')), apellidos: txt(c('apellidos')) ?? '', fechaNac: fecha(c('fecha nacimiento', 'fecha nac', 'nacimiento')) ?? null,
    sexo: (txt(c('sexo')) ?? '').toUpperCase().slice(0, 1), telefono: txt(c('telefono')) ?? '', whatsapp: (txt(c('whatsapp')) ?? '').replace(/\D/g, ''), email: txt(c('email', 'correo')) ?? '',
    direccion: txt(c('direccion')) ?? '', alergias: txt(c('alergias')) ?? '', observaciones: txt(c('observaciones')) ?? '',
    consentimientoDatos: si(c('consentimiento datos', 'consentimiento')) ?? false, consentimientoWhatsapp: si(c('consentimiento whatsapp', 'acepta whatsapp')) ?? false } }; });

  if (entidad === 'medicos') return filas.map((f, i) => { const c = leer(f); return { fila: i + 2, nombre: `${txt(c('apellidos')) ?? ''} ${txt(c('nombres')) ?? ''}`.trim(), ruta: '/medicos', cuerpo: {
    cmp: txt(c('cmp')), nombres: txt(c('nombres')), apellidos: txt(c('apellidos')) ?? '', especialidad: txt(c('especialidad')) ?? '', rne: txt(c('rne')) ?? '',
    centroTrabajo: txt(c('centro trabajo', 'centro de trabajo', 'clinica')) ?? '', telefono: txt(c('telefono')) ?? '', whatsapp: (txt(c('whatsapp')) ?? '').replace(/\D/g, ''), email: txt(c('email', 'correo')) ?? '' } }; });

  if (entidad === 'productos') {
    const cats = await q<{ id: string; nombre: string }>('SELECT id, nombre FROM core.categoria');
    const cat = new Map(cats.map((x) => [clave(x.nombre), x.id]));
    return filas.map((f, i) => {
      const c = leer(f), nombre = txt(c('nombre')) ?? '', categoria = txt(c('categoria')) ?? '';
      const categoriaId = cat.get(clave(categoria));
      if (!categoriaId) return { fila: i + 2, nombre, error: `La categoría «${categoria}» no existe (créala en Maestros → Categorías).` };
      const afect = (txt(c('afectacion igv', 'igv')) ?? 'GRAVADO').toUpperCase();
      return { fila: i + 2, nombre, ruta: '/productos', cuerpo: {
        codigo: txt(c('codigo')) ?? '', nombre, categoriaId, unidad: (txt(c('unidad')) ?? 'UNIDAD').toUpperCase(), precioConIgv: numero(c('precio', 'precio con igv', 'precio venta')),
        tipo: (txt(c('tipo')) ?? 'TERMINADO').toUpperCase(), marca: txt(c('marca')), laboratorio: txt(c('laboratorio')),
        afectacionIgv: afect.startsWith('EXO') || afect === '20' ? '20' : afect.startsWith('INA') || afect === '30' ? '30' : '10',
        requiereReceta: si(c('requiere receta', 'receta')), registroSanitario: txt(c('registro sanitario')), principioActivo: txt(c('principio activo')) } };
    });
  }

  if (entidad === 'catalogo' || entidad === 'insumos') {
    const existentes = new Set((await q<{ n: string }>("SELECT lower(nombre) n FROM core.insumo UNION ALL SELECT 'p:' || lower(nombre) FROM core.producto")).map((x) => x.n));
    const vistos = new Set<string>();
    const tipos: Record<string, string> = { SUSTANCIA: 'ACTIVO', SUSTANCIAS: 'ACTIVO', ACTIVO: 'ACTIVO', 'PRINCIPIO ACTIVO': 'ACTIVO', EXCIPIENTE: 'EXCIPIENTE',
      BASE: 'BASE', BASES: 'BASE', ENVASE: 'ENVASE', ENVASES: 'ENVASE' };
    return filas.map((f, i) => {
      const c = leer(f), nombre = txt(c('producto', 'nombre', 'descripcion')) ?? '', tipoTxt = (txt(c('tipo insumo', 'tipo')) ?? '').toUpperCase().replace(/[:\s]+$/, '');
      const codigo = (txt(c('codigo')) ?? '').toUpperCase(), precio = numero(c('precio', 'precio venta')), stock = si(c('maneja stock', 'maneja sotck', 'stock'));
      const producto = /^PRODUCTOS? TERMINADOS?$/.test(tipoTxt);
      const llave = (producto ? 'p:' : '') + nombre.toLowerCase();
      if (!nombre) return { fila: i + 2, nombre, error: 'Fila sin nombre.' };
      // Nombres repetidos: se carga el primero; el resto se informa para que lo revisen (no se duplica).
      if (vistos.has(llave) || existentes.has(llave)) return { fila: i + 2, nombre, error: `Nombre repetido${codigo ? ` (código ${codigo})` : ''}: ya se cargó uno igual. Revísalo o cámbiale el nombre.` };
      vistos.add(llave);
      if (producto) {
        if (entidad === 'insumos') return { fila: i + 2, nombre, error: 'Es un producto terminado: cárgalo como producto.' };
        return { fila: i + 2, nombre, ruta: '/productos', cuerpo: { codigo, nombre, categoriaId: 'POR_CLASIFICAR', unidad: 'UNIDAD', precioConIgv: precio ?? 0, estado: 'ACTIVO', tipo: 'TERMINADO' } };
      }
      const tipo = tipos[tipoTxt];
      if (!tipo) return { fila: i + 2, nombre, error: `Tipo «${tipoTxt || '(vacío)'}» desconocido: usa PRODUCTOS TERMINADOS, SUSTANCIA, BASE o ENVASE.` };
      const unidad = tipo === 'ENVASE' ? 'UNIDAD' : 'G';
      const via = (txt(c('aplicacion', 'via')) ?? '').toUpperCase();
      return { fila: i + 2, nombre, ruta: '/insumos', cuerpo: {
        codigo, nombre, tipo, unidad, unidadInventario: unidad, minimo: 0, proveedor: '', activo: true,
        // El ingeniero: sustancias y bases no llevan stock; los envases se pueden activar después en Insumos.
        manejaStock: stock ?? false, requiereLote: stock ?? false,
        precioVenta: tipo === 'BASE' && precio && precio > 0 ? precio : null,
        viaAplicacion: via === 'USO EXTERNO' || via === 'USO INTERNO' ? via : null } };
    });
  }

  if (entidad === 'formulas') {
    // Una fila por componente; las filas con el mismo «código fórmula» forman una fórmula.
    const insumos = await q<{ id: string; codigo: string }>('SELECT id, codigo FROM core.insumo');
    const ins = new Map(insumos.map((x) => [x.codigo.toUpperCase(), x.id]));
    const grupos = new Map<string, Array<{ fila: number; c: ReturnType<typeof leer> }>>();
    filas.forEach((f, i) => { const c = leer(f); const k = (txt(c('codigo formula', 'formula')) ?? `#${i}`).toUpperCase(); grupos.set(k, [...(grupos.get(k) ?? []), { fila: i + 2, c }]); });
    return [...grupos.values()].map((g) => {
      const c = g[0].c, nombre = txt(c('nombre')) ?? '';
      const faltan = g.map((x) => txt(x.c('insumo', 'codigo insumo'))?.toUpperCase()).filter((x) => !x || !ins.has(x));
      if (faltan.length) return { fila: g[0].fila, nombre, error: `Insumo inexistente: ${faltan.map((x) => x || '(vacío)').join(', ')}.` };
      return { fila: g[0].fila, nombre, ruta: '/formulas', cuerpo: {
        nombre, formaFarmaceutica: txt(c('forma farmaceutica', 'forma')), viaAplicacion: txt(c('via', 'via aplicacion')) ?? 'USO EXTERNO',
        unidadTotal: (txt(c('unidad total', 'unidad')) ?? 'G').toUpperCase(), cantidadBase: numero(c('cantidad base')) ?? 100, vigenciaMeses: numero(c('vigencia meses', 'vigencia')) ?? 6,
        instrucciones: txt(c('instrucciones')) ?? '',
        componentes: g.map((x) => ({ insumoId: ins.get(txt(x.c('insumo', 'codigo insumo'))!.toUpperCase()), modo: (txt(x.c('modo')) ?? 'PORCENTAJE').toUpperCase().replace('C.S.P.', 'CSP'),
          valor: numero(x.c('valor', 'cantidad', 'porcentaje')) ?? 0, unidad: (txt(x.c('unidad componente', 'unidad insumo')) ?? 'G').toUpperCase(), esActivo: si(x.c('activo', 'principio activo')) ?? false })) } };
    });
  }
  return [];
}

export async function rutasMigracion(app: FastifyInstance) {
  app.post('/migracion/:entidad', { preHandler: autenticar, bodyLimit: 4 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { entidad } = req.params as { entidad: string };
    if (!['pacientes', 'medicos', 'productos', 'insumos', 'catalogo', 'formulas'].includes(entidad)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'Entidad inexistente.'));
    const p = z.object({ filas: z.array(z.record(z.string(), z.unknown())).min(1).max(3000) }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Envía entre 1 y 3000 filas.'));
    const creados: Array<{ fila: number; nombre: string }> = [];
    const errores: Array<{ fila: number; nombre: string; motivo: string }> = [];
    // Los productos terminados del catálogo entran en «Por clasificar» (la crea la migración 101; aquí se
    // repone si alguien la borró, p. ej. una semilla que vacía categorías). Solo quien puede editar maestros.
    if (entidad === 'catalogo' && req.usuario!.permisos.has('maestros.editar')) {
      await q(`INSERT INTO core.categoria (id, nombre, orden, codigo) SELECT 'POR_CLASIFICAR', 'Por clasificar', 99, 'POR_CLASIFICAR'
               WHERE NOT EXISTS (SELECT 1 FROM core.categoria WHERE id = 'POR_CLASIFICAR' OR upper(codigo) = 'POR_CLASIFICAR')`);
    }
    for (const x of await cuerpos(entidad, p.data.filas)) {
      if ('error' in x) { errores.push({ fila: x.fila, nombre: x.nombre, motivo: x.error }); continue; }
      const r = await app.inject({ method: 'POST', url: `/api/v1${x.ruta}`, payload: x.cuerpo as object, remoteAddress: req.ip,
        headers: { authorization: req.headers.authorization ?? '', 'content-type': 'application/json', 'x-migracion': '1' } });
      if (r.statusCode === 201 || r.statusCode === 200) creados.push({ fila: x.fila, nombre: x.nombre });
      else {
        // La primera fila sin permiso corta: las demás fallarían igual.
        const b = r.json<{ title?: string; detail?: string }>();
        errores.push({ fila: x.fila, nombre: x.nombre, motivo: b.detail ?? b.title ?? `Error ${r.statusCode}` });
        if (r.statusCode === 401 || r.statusCode === 403) break;
      }
    }
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: 'MIGRACION_IMPORTADA', entidad,
      entidadId: null, detalle: { filas: p.data.filas.length, creados: creados.length, errores: errores.length }, ip: req.ip });
    return { creados, errores };
  });
}
