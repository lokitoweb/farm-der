// node --test tests/formulas-calculo.test.mjs   (requiere `pnpm --filter @dermofarm/api build`)
// Motor de cálculo de fórmulas magistrales, sin base ni API: casos del informe (RF-16) y de seguridad (R05).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcularFormula, composicionEtiqueta, ErrorFormula } from '../apps/api/dist/src/formulas.js';

const U = { G: { familia: 'MASA', factor: 0.001 }, KG: { familia: 'MASA', factor: 1 }, ML: { familia: 'VOLUMEN', factor: 0.001 }, L: { familia: 'VOLUMEN', factor: 1 }, UNIDAD: { familia: 'CONTEO', factor: 1 } };
const ins = (id, unidadInventario = 'G', densidad = null) => ({ id, nombre: id, unidadInventario, densidad });
const F = { unidadTotal: 'G', cantidadBase: 100 };

test('informe RF-16: 30 g con azufre 2 % → 0.6 g y el c.s.p. completa', () => {
  const l = calcularFormula(F, [
    { insumo: ins('Azufre'), modo: 'PORCENTAJE', valor: 2, unidad: 'G', esActivo: true },
    { insumo: ins('Ácido salicílico'), modo: 'PORCENTAJE', valor: 3, unidad: 'G', esActivo: true },
    { insumo: ins('Loción base'), modo: 'CSP', valor: 0, unidad: 'G', esActivo: false },
    { insumo: ins('Frasco 30 mL', 'UNIDAD'), modo: 'FIJO', valor: 1, unidad: 'UNIDAD', esActivo: false },
  ], 30, U);
  const de = (n) => l.find((x) => x.nombre === n);
  assert.equal(de('Azufre').cantidad, 0.6);
  assert.equal(de('Ácido salicílico').cantidad, 0.9);
  assert.equal(de('Loción base').cantidad, 28.5);
  assert.equal(de('Frasco 30 mL').cantidad, 1, 'el envase no escala ni ocupa el total');
  assert.deepEqual(l.map((x) => x.nombre), ['Azufre', 'Ácido salicílico', 'Loción base', 'Frasco 30 mL'], 'respeta el orden de la fórmula');
});

test('cantidad por base escala con el total', () => {
  const l = calcularFormula(F, [{ insumo: ins('Urea'), modo: 'CANTIDAD', valor: 10, unidad: 'G', esActivo: true },
    { insumo: ins('Crema'), modo: 'CSP', valor: 0, unidad: 'G', esActivo: false }], 50, U);
  assert.equal(l[0].cantidad, 5);
  assert.equal(l[1].cantidad, 45);
});

test('peso ↔ volumen: con densidad convierte, sin densidad rechaza', () => {
  // Fórmula en gramos, glicerina se lleva en mL (densidad 1.26): 12.6 g = 10 mL.
  const l = calcularFormula(F, [{ insumo: ins('Glicerina', 'ML', 1.26), modo: 'PORCENTAJE', valor: 42, unidad: 'G', esActivo: false },
    { insumo: ins('Agua'), modo: 'CSP', valor: 0, unidad: 'G', esActivo: false }], 30, U);
  assert.equal(l[0].cantidad, 10);
  assert.equal(l[0].unidad, 'ML');
  assert.throws(() => calcularFormula(F, [{ insumo: ins('Alcohol', 'ML', null), modo: 'PORCENTAJE', valor: 10, unidad: 'G', esActivo: false }], 30, U),
    (e) => e instanceof ErrorFormula && /densidad/.test(e.message));
});

test('seguridad: porcentajes sin espacio para el c.s.p., dos c.s.p. o componentes que exceden el total', () => {
  assert.throws(() => calcularFormula(F, [{ insumo: ins('A'), modo: 'PORCENTAJE', valor: 60, unidad: 'G', esActivo: true },
    { insumo: ins('B'), modo: 'PORCENTAJE', valor: 40, unidad: 'G', esActivo: true }, { insumo: ins('C'), modo: 'CSP', valor: 0, unidad: 'G', esActivo: false }], 30, U), ErrorFormula);
  assert.throws(() => calcularFormula(F, [{ insumo: ins('A'), modo: 'CSP', valor: 0, unidad: 'G', esActivo: false },
    { insumo: ins('B'), modo: 'CSP', valor: 0, unidad: 'G', esActivo: false }], 30, U), /un componente/);
  assert.throws(() => calcularFormula(F, [{ insumo: ins('Urea'), modo: 'CANTIDAD', valor: 120, unidad: 'G', esActivo: true },
    { insumo: ins('Crema'), modo: 'CSP', valor: 0, unidad: 'G', esActivo: false }], 30, U), /no queda espacio/);
  assert.throws(() => calcularFormula(F, [{ insumo: ins('A'), modo: 'PORCENTAJE', valor: 2, unidad: 'G', esActivo: true }], 0, U), /mayor que cero/);
});

test('composición de la etiqueta: solo activos, en mayúsculas', () => {
  assert.equal(composicionEtiqueta([
    { nombre: 'Azufre', modo: 'PORCENTAJE', valor: 2, unidad: 'G', esActivo: true },
    { nombre: 'Ácido salicílico', modo: 'PORCENTAJE', valor: 3, unidad: 'G', esActivo: true },
    { nombre: 'Loción base', modo: 'CSP', valor: 0, unidad: 'G', esActivo: false },
  ], F), 'AZUFRE 2% + ÁCIDO SALICÍLICO 3%');
});
