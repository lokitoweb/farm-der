-- Limpieza de parámetros heredados de Tanta (panadería, reparto y costeo por horno) que no aplican a Dermofarm.
-- Ningún dato se pierde: el código y las funciones que aún los leen tienen su valor por defecto (coalesce).
-- excluir_pan_vencido se quita a propósito: un producto vencido nunca se vende (DIGEMID); el defecto es excluirlo.
DELETE FROM core.parametro WHERE clave IN (
  'excluir_pan_vencido', 'hora_corte_mismo_dia', 'ofertas_pedido_cliente', 'cliente_max_direcciones',
  'venta_stock_descuento_maximo', 'tolerancia_produccion', 'merma_proceso_defecto', 'formula_merma',
  'cif_base_prorrateo', 'sueldo_base', 'factor_beneficios', 'horas_mes', 'horas_horno_dia', 'dias_trabajados_mes',
  'dias_pago_entrega', 'dias_pago_entrega_max', 'permitir_saldo_negativo', 'pos_permitir_sin_stock'
);

-- El aviso de lotes por vencer pasa de «pan» a productos de farmacia, con una ventana acorde (30 días).
UPDATE core.parametro
   SET clave = 'dias_alerta_vencimiento_producto', valor = '30',
       descripcion = 'Días antes del vencimiento de un lote de producto para avisar a Almacén (0 = el mismo día)'
 WHERE clave = 'dias_alerta_vencimiento_pan'
   AND NOT EXISTS (SELECT 1 FROM core.parametro WHERE clave = 'dias_alerta_vencimiento_producto');
DELETE FROM core.parametro WHERE clave = 'dias_alerta_vencimiento_pan';

UPDATE core.parametro SET descripcion = 'Días antes del vencimiento de un lote de insumo para avisar a Almacén'
 WHERE clave = 'dias_alerta_vencimiento';
