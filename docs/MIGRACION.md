# Migración de datos a Dermofarm

Pantalla: **Configuración y Seguridad → Migración de datos**. Cada paso descarga su plantilla Excel, la carga
y muestra las filas con error y su motivo. Las filas válidas se guardan aunque otras fallen: se corrige el
archivo y se vuelve a cargar. Cada fila pasa por el mismo alta manual del sistema, con la misma validación,
cifrado de datos de salud, permisos y auditoría. No hay un «atajo» que salte las reglas.

## Orden

| Paso | Qué | Antes hace falta | Control de duplicados |
|---|---|---|---|
| 0 | Empresa, agencias, almacenes, series, categorías, usuarios y roles | Configuración | — |
| 1 | Insumos (Maestros → Insumos → Importar) | Unidades y proveedores | Nombre y código |
| 2 | Productos | Categorías | Código |
| 3 | Fórmulas maestras (una fila por componente) | Insumos | Una fórmula vigente por código |
| 4 | Médicos | — | CMP |
| 5 | Pacientes | Consentimiento firmado (Ley 29733) | Tipo y número de documento |
| 6 | Stock inicial por lote y almacén | Productos, insumos, almacenes | Mismo ítem + lote + almacén |

## Reglas que conviene conocer

- **Fechas** en formato peruano (05/03/1990) o ISO (1990-03-05). **Montos** con coma o punto («1.234,50», «S/ 59.90»).
- **Sí/No**: SI, SÍ, X, 1 o VERDADERO marcan «sí».
- **Pacientes**: sin «Consentimiento datos = SI» no se guardan alergias ni observaciones. WhatsApp con código de país
  (51…); los avisos solo salen con «Consentimiento WhatsApp = SI».
- **Fórmulas**: las filas con el mismo «Código fórmula» forman una fórmula; los datos de cabecera se leen de la
  primera. Modo: PORCENTAJE, CANTIDAD, FIJO o CSP (c.s.p., uno por fórmula). Al menos un componente con Activo = SI.
- **Stock inicial**: solo antes de operar (si el ítem ya tiene ventas, compras o consumos, se ajusta con un conteo).
  Varios lotes del mismo producto suman con costo promedio. Cargar dos veces el mismo archivo **no duplica** el stock.
  «almacen» es el código del almacén (ALM-02…): define la agencia del lote.
- Límite: 2000 filas por archivo y 20 cargas por minuto.

## Cuadre antes de salir a producción

1. Reportes → **F-11** (lotes por vencer) y **Kárdex valorizado** (A-01): el total por almacén debe coincidir con el inventario físico contado.
2. Contar 20 ítems al azar por agencia y comparar contra el sistema.
3. Revisar 10 pacientes y 10 fórmulas al azar contra la fuente (nombres, documentos, componentes y porcentajes).
4. Guardar el acta del cuadre (firmada por Gerencia y el Q.F.) junto al checklist de salida.
