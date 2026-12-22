# Dermofarm · Análisis del informe técnico y plan de implementación

Fuente: *Informe técnico · Sistema integral Dermofarm v1.0 (Esolutionsnet, 11/12/2026)*: 14 módulos, 35
requerimientos (RF-01 a RF-35), 6 fases. Este documento dice qué se toma tal cual, qué se corrige y en
qué orden se construye sobre la base existente.

## 1. Lo que el informe pide

Sistema único para una dermofarmacia que **prepara fórmulas magistrales** (según receta médica) y
**vende productos terminados**, con varias agencias. Flujo central (flujo A del informe):

paciente (DNI/RENIEC) → receta del médico (CMP) con imagen/PDF → cada ítem indica si requiere
preparación → orden de producción → preparación y consumo real → **verificación y firma del Q.F.** →
etiqueta 80×45 mm con QR de WhatsApp → venta (paciente ≠ cliente de facturación) → comprobante SUNAT.

## 2. Correcciones y mejoras al informe

| # | Tema | Informe | Propuesta | Por qué |
|---|---|---|---|---|
| 1 | Vencimiento de la preparación | FV = FF + vigencia de la fórmula | **FV = la fecha más temprana** entre FF + vigencia y el vencimiento de los lotes de insumo consumidos | Una preparación no puede durar más que el insumo que lleva |
| 2 | Cálculo de fórmulas | % y c.s.p. | Distinguir % p/p y % p/v; exigir densidad para pasar de g a mL; bloquear si los activos suman ≥ 100 % | El error de unidades llega al paciente (riesgo R05) |
| 3 | Firma del Q.F. | Registro del Q.F. responsable | La firma exige **reautenticación** (clave o TOTP) del propio Q.F. | Nadie firma desde la sesión abierta de otro |
| 4 | Datos de salud | Consentimiento y roles | Además: **cifrado en reposo** de diagnóstico y alergias y **bitácora de lectura** de la ficha del paciente | Ley 29733: datos sensibles; también se audita quién los ve |
| 5 | Sustancias fiscalizadas | "Módulo opcional" futuro | Marcar desde ya el insumo como fiscalizado en el modelo | Evita rehacer el modelo cuando llegue el libro oficial |
| 6 | Matriz de roles | Tabla §9 | Reconstruida con lógica de farmacia (ver migración 087): el Preparador no ve costos; el Cajero no anula comprobantes; el Contador lee costos y caja | La tabla del informe tiene celdas incoherentes |
| 7 | Inconsistencias internas | — | Horas 2,806 (tabla 3.1) vs 3,227 (con gestión); RF-03 "transferencias" figura en M01 pero es de inventario | A corregir en la versión 1.1 del informe |
| 8 | Multiempresa | Una sola razón social | **Multiempresa** (pedido del cliente): una base de datos por empresa | Aísla datos fiscales y de salud entre razones sociales |

## 3. Qué se reutiliza de la base existente

Autenticación (Argon2id, JWT + refresco rotatorio, TOTP, bloqueo), permisos por rol calculados en el
servidor, auditoría encadenada inmutable, idempotencia, correlativos sin saltos, kárdex inmutable con
lotes y vencimientos, compras con verificación, caja, reportes exportables a Excel y la interfaz
(tablas, filtros, formularios, temas). Lo propio de la panadería (pedidos con despacho, turnos de
horno, hojas de producción, listas de precio por canal, costos indirectos por horas de horno) se
retira del menú y se reemplaza módulo por módulo.

## 4. Fase 0 · Fundamentos (hecho)

- Instalación limpia: nombre, paquetes, base (`dermofarm`), contenedores y puertos propios; semilla
  sin datos de ejemplo; identidad visual azul clínica (informe §15) e ingreso nuevo.
- Multiempresa (una base por empresa, alta desde la web) y multiagencia (agencia con código SUNAT,
  almacenes por agencia, rol por agencia, selector de agencia en la barra superior).
- Roles de Dermofarm: Administrador, Gerente, Químico Farmacéutico, Preparador, Cajero/Vendedor,
  Almacén, Contador (+ Superadministrador y Soporte).
- Túnel Cloudflare para trabajo conjunto (`pnpm tunel`).
- Pruebas: la suite heredada completa sigue en verde y se agregó `tests/multiempresa.test.mjs`.

## 5. Fase 1 · Maestros de farmacia (hecho)

- **Pacientes** (RF-08): documento DNI/CE/pasaporte o sin documento (menores), búsqueda por DNI o nombre,
  consentimiento de datos y de WhatsApp con fecha y responsable. Alergias y observaciones **cifradas en
  la base** y bitácora de cada lectura de la ficha (consultable por auditoría).
- **Médicos** (RF-09): CMP único validado, especialidad, RNE y centro de trabajo.
- **Clientes de facturación** (RF-10): RUC con dígito verificador. La base ya admite enlazar un cliente con su paciente o médico; el enlace desde la pantalla llega con la venta (fase 4).
- **Productos** (RF-05): tipo terminado/elaborado, marca, laboratorio, principio activo, registro
  sanitario DIGEMID, afectación del IGV (catálogo 07 SUNAT), venta con receta, código de barras y hasta 8
  imágenes con principal.
- **Insumos** (RF-04): control de lote y vencimiento, stock mínimo y máximo, densidad (g/mL) para las
  fórmulas y marca de sustancia fiscalizada.
- **Proveedores** (RF-06): RUC con dígito verificador e historial de compras.
- Catálogos iniciales de farmacia (tipos de insumo, unidades, categorías) en cada empresa nueva.

## 6. Fase 2 · Recetas e inventario por agencia (hecho)

- **Recetas médicas** (RF-13/14/15): se registran en la agencia de trabajo; cada ítem es un producto o una
  fórmula magistral escrita como la indicó el médico. *Requiere preparación* lo decide el servidor
  (fórmula o producto elaborado). Diagnóstico cifrado, vigencia por defecto de 30 días (Parámetros),
  imagen o PDF de la receta hasta 10 MB **privados** (solo con permiso, sin caché). Sin consentimiento
  del paciente no se registra la receta.
- **Historial y repetir receta** (flujo E): línea de tiempo en la ficha del paciente; "Repetir" precarga
  la atención con fecha de hoy y la nueva receta recuerda de cuál viene. Las recetas no se editan: se anulan
  con motivo.
- **Stock por almacén y agencia** (RF-11/12): cada lote pertenece a un almacén; las salidas consumen FEFO
  dentro de su almacén. El stock global sigue igual para ventas, compras y producción.
- **Transferencias** (RF-02): envío desde la agencia de origen (lotes FEFO, nunca vencidos) → en tránsito →
  recepción en la agencia de destino con el mismo lote y vencimiento; las diferencias exigen observación;
  anular un envío devuelve los lotes al origen. Dos asientos de kárdex por lote.
- Pendiente para la fase 4: que la venta en una agencia descuente del almacén de esa agencia (hoy las
  ventas y compras siguen en el almacén principal).

## 7. Fase 3 · Producción magistral y etiqueta (hecho)

- **Fórmulas maestras versionadas** (RF-16): componentes por % del total, cantidad por base, fijo por
  preparación (envases) o c.s.p. El cálculo se prueba al guardar: rechaza porcentajes sin espacio para el
  c.s.p., componentes que exceden el total y peso ↔ volumen sin densidad. Editar crea una versión nueva;
  cada preparación conserva la suya. Caso del informe verificado: 30 g con azufre 2 % = 0.6 g.
- **Preparaciones** (RF-17/18): a demanda desde el ítem de la receta (una por ítem; receta vigente) o
  anticipadas por lote. El consumo teórico se congela al crear la orden.
- **Consumo y costo** (RF-19): descuenta insumos y envases del almacén de la agencia, por lotes FEFO sin
  vencidos, con trazabilidad de los lotes usados. Diferencias mayores a la tolerancia (Parámetros, 10 %)
  exigen justificación. Costo = insumos + mano de obra (parámetro).
- **Vencimiento (FV)** = la fecha más temprana entre FF + vigencia de la fórmula y el vencimiento de los
  lotes de insumo usados (corrección al informe).
- **Verificación del Q.F.** (RF-22): checklist de calidad y firma con **su propia contraseña**; sin
  verificación no hay etiqueta ni entrega. Aprobar una anticipada ingresa el lote al stock vendible.
- **Etiqueta 80 × 45 mm** (RF-20/21): RP, siglas del preparador, QR de WhatsApp de la agencia, forma y
  c.s.p., composición de activos en mayúsculas, vía, paciente, indicaciones (letra que se ajusta y trunca
  con «…»), FF/FV, PAO, conservación y advertencias en franja azul, Q.F. con CQFP y sello Fórmula Magistral.
  Tamaño configurable en Parámetros (80 u 81 mm). Impresión por navegador (PDF / impresora); cada
  impresión queda registrada y la reimpresión exige permiso y motivo.
- «ABJ» = precio en letras (aclarado por el ingeniero, dic-2026; clave de 10 letras en Parámetros, por confirmar). Pendiente:
  significado de «RP» (hoy = número de preparación) y la impresora real (ZPL/TSPL si fuera necesario).

## 8. Fase 4 · Ventas, facturación y caja (hecho)

- **Punto de venta** (RF-23): búsqueda por nombre, marca, código o lector de barras; tarjetas con imagen,
  precio y stock vigente de la agencia; carrito a la derecha; atajos F4 (buscar) y F2 (cobrar); modo tablet.
- **Venta de receta y mixta**: productos + preparaciones verificadas por el Q.F. del paciente; la
  preparación queda *entregada* y la receta *atendida*. Productos con «requiere receta» exigen la receta.
- **Paciente ≠ cliente** (RF-24): quien recibe queda en la venta; el comprobante va a nombre del cliente
  (DNI, CE o RUC), que se registra solo para la próxima vez.
- **Comprobantes** (RF-25): nota de pedido (interna, convertible en boleta o factura), boleta, factura
  (RUC válido, razón social y dirección; bloquea RUC no activo/no habido si la consulta lo dice),
  cortesía (con permiso, sin cobro, operación gratuita, descuenta stock) y nota de crédito al anular.
  Series y correlativos por agencia, con bloqueo: sin saltos ni duplicados con varias cajas a la vez.
  Boleta con documento del cliente desde el umbral de Parámetros (S/ 700, validar con el contador).
- **Facturación electrónica** (RF-26): detrás de un adaptador. *Simulado* para pruebas; *Nubefact*
  implementado según su API pública (**validar con la cuenta beta del cliente**). Pendiente → envío al
  emitir y reintentos automáticos con espera creciente (contingencia); rechazos con su causa y reenvío.
- **Medios de pago** (RF-28): efectivo (con vuelto), Yape, Plin, tarjeta y transferencia con número de
  operación; pago mixto.
- **Caja por turno** (RF-30): apertura con sencillo, ingresos/egresos, arqueo por medio de pago, cierre
  con diferencia (obligatorio explicarla) e historial de turnos.
- **Consulta DNI/RUC** (RF-31): adaptador con caché local; *ninguno*, *HTTP* (proveedor externo) o
  *simulado* (solo pruebas). Si falla, se escribe a mano.
- **Stock por agencia en la venta**: cada venta descuenta del almacén de productos de su agencia, por
  lotes FEFO vigentes; anular devuelve el stock al mismo lote.
- Configurable desde Configuración → SUNAT y RENIEC (tokens cifrados).
- **Cotizaciones** (RF-27): productos (precio de lista) y preparaciones (precio libre), vigencia en Parámetros, envío
  por WhatsApp (wa.me) o impresa/PDF, seguimiento emitida → enviada → aceptada (vencida se calcula) y «Vender en el
  POS» que carga el carrito y la marca convertida en la misma transacción de la venta.
- Pendiente: resumen diario de boletas si el OSE elegido lo exige, adelantos y saldos.

## 8b. Fase 5 · Integraciones y gestión (hecho)

- **Reportes de farmacia** (RF-33, informe §10): grupo «Farmacia» (F-xx) en Reportes, con filtro por agencia
  (vacío = consolidado), Excel y PDF. Los que la base ya tenía se reutilizan, ahora también con agencia.

  | N.° informe | Reporte | Dónde |
  |---|---|---|
  | 1 | Ventas por agencia / medio de pago | F-01 |
  | 2 | Ventas por producto y categoría | G-02, G-03, G-15 |
  | 3 | Ventas por médico | F-03 |
  | 4 · 5 | Preparaciones por estado · tiempo de entrega | F-04 · F-05 |
  | 6 · 7 | Rendimiento por fórmula · costo y margen | F-06 · F-07 |
  | 8 · 9 · 10 | Kárdex de insumos · valorizado · stock mínimo | Kárdex, A-01, A-02 |
  | 11 | Lotes vencidos y por vencer (30/60/90) | F-11 |
  | 12 | Diferencias de inventario físico | Conteos de insumos heredados (aún sin agencia ni productos: pendiente) |
  | 13 · 14 | Compras por proveedor · cierres de caja | F-13 · F-14 |
  | 15 · 16 | Libro de ventas SUNAT · comprobantes pendientes | F-15 · F-16 |
  | 17 | Conciliación bancaria | F-17 |
  | 18 | Cuentas por cobrar / adelantos | G-11 (adelantos de POS: pendiente) |
  | 19 · 20 | Recetas por paciente · recompra | F-19 · F-20 |
  | 21 · 22 · 23 · 24 | Ranking médicos · cotizaciones · WhatsApp · auditoría crítica | F-21 · F-22 · F-23 · F-24 |

- **Médicos e incentivos** (RF-32): ranking mensual en vivo (recetas, ventas atribuidas, pacientes, ticket);
  reglas configurables (% de lo vendido, S/ por receta o monto fijo; meta mínima y tope); cálculo del mes que
  solo rehace lo propuesto; **doble control**: quien calcula no aprueba; entrega registrada con su detalle.
- **Conciliación bancaria** (RF-29): cuentas de la empresa y qué medios se depositan en cada una; extracto
  Excel/CSV con encabezados de cualquier banco (fecha, operación, monto en formato peruano); conciliación
  automática por monto ±3 días y número de operación, sin adivinar si hay dos candidatos; manual, ignorar y
  liberar; un movimiento repetido no entra dos veces.
- **WhatsApp v1** (RF-31): wa.me con plantillas editables en Configuración; avisos y recordatorios solo con
  consentimiento; cada mensaje queda en la ficha del paciente y en F-23. Respuestas, entregado y leído
  requieren la **Cloud API de Meta** (decisión del cliente: BSP, número y plantillas aprobadas).

## 8c. Fase 6 · Preparación de la salida (hecho lo que no depende del cliente)

- **Migración**: Configuración → Migración de datos (productos, fórmulas, médicos, pacientes y stock por lote),
  cada fila por el alta manual; guía en docs/MIGRACION.md. El saldo inicial admite varios lotes y almacenes
  sin duplicarse si se carga dos veces.
- **Respaldos multiempresa**: el respaldo diario y el previo al despliegue cubren la matriz **y cada base de
  empresa** (antes solo la matriz). restore.sh restaura la base que indica el archivo.
- **Revisión de seguridad** de ventas y gestión: 12 hallazgos corregidos con su prueba
  (tests/revision-seguridad.test.mjs): médico solo desde la receta, producto con receta según lo recetado,
  precio libre no bajo el costo, comprobantes y reportes por agencia sin consolidado, envío a SUNAT con candado y
  sin degradar aceptados, conversión/anulación y cierre de turno sin carreras, doble control completo de
  incentivos, consentimiento en todo WhatsApp a pacientes, URL de OSE/RENIEC sin red interna, Gerente con turno.
- **Carga**: tests/carga.mjs, 30 usuarios: p95 785 ms sin errores (meta < 2 s).
- **Capacitación y salida**: docs/MANUAL-POR-ROL.md y docs/SALIDA-PRODUCCION.md (checklist a firmar).
- Pendiente del cliente: datos reales, proveedores (OSE, DNI/RUC, WhatsApp), UAT con usuarios y servidor.

## 9. Plan por fases

| Fase | Contenido (RF del informe) | Base que se adapta |
|---|---|---|
| F1 Maestros | Pacientes con consentimiento (RF-08), médicos con CMP único (RF-09), clientes persona natural/jurídica (RF-10), productos con código de barras, IGV, marca, laboratorio y varias imágenes (RF-05), insumos con conversiones y lote (RF-04), proveedores con RUC validado (RF-06) | Maestros, catálogos, imágenes de producto |
| F2 Inventario y recetas | Kárdex por almacén y agencia con FEFO (RF-11/12), compras (RF-13), transferencias entre agencias (RF-02), recetas con archivos e historial y "repetir receta" (RF-14/15/16) | Kárdex, lotes, compras, conteos |
| F3 Producción y etiqueta | Fórmulas maestras versionadas con % y c.s.p. (RF-17), producción a demanda y anticipada (RF-18/19), consumo y costeo (RF-20), calidad y firma del Q.F. (RF-22), etiqueta 80×45 con QR (RF-21) | Recetas versionadas, órdenes de producción, requisiciones |
| F4 Ventas y facturación | POS con imágenes (RF-23), paciente ≠ cliente (RF-24), nota de pedido / boleta / factura / cortesía (RF-25), SUNAT vía OSE detrás de un adaptador (RF-26), cotizaciones (RF-27), medios de pago mixtos (RF-28), caja por turno (RF-30), RENIEC/SUNAT con caché (RF-31) | Ventas, cobranza, caja |
| F5 Integraciones y gestión | WhatsApp (wa.me en v1, Cloud API después) (RF-32), conciliación bancaria (RF-29), incentivos a médicos (RF-33), dashboards y 24 reportes (RF-34) | Reportes, caja grande (cuentas) |
| F6 Salida | Migración de datos, UAT, capacitación, despliegue (RF-35) | Despliegue con Caddy y respaldos |

## 10. Decisiones pendientes del cliente (informe §16)

Medida real de la etiqueta (80 mm u 8.1 cm) · significado de "RP" y "ABJ" · tratamiento tributario
de la cortesía · proveedor OSE/PSE · proveedor de API RENIEC/SUNAT · bancos y pasarelas · sustancias
fiscalizadas · número de agencias, cajas e impresoras · vigencia por forma farmacéutica · marca del
sistema (Dermofarm con crédito de Esolutionsnet).
