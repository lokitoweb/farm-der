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

## 6. Plan por fases

| Fase | Contenido (RF del informe) | Base que se adapta |
|---|---|---|
| F1 Maestros | Pacientes con consentimiento (RF-08), médicos con CMP único (RF-09), clientes persona natural/jurídica (RF-10), productos con código de barras, IGV, marca, laboratorio y varias imágenes (RF-05), insumos con conversiones y lote (RF-04), proveedores con RUC validado (RF-06) | Maestros, catálogos, imágenes de producto |
| F2 Inventario y recetas | Kárdex por almacén y agencia con FEFO (RF-11/12), compras (RF-13), transferencias entre agencias (RF-02), recetas con archivos e historial y "repetir receta" (RF-14/15/16) | Kárdex, lotes, compras, conteos |
| F3 Producción y etiqueta | Fórmulas maestras versionadas con % y c.s.p. (RF-17), producción a demanda y anticipada (RF-18/19), consumo y costeo (RF-20), calidad y firma del Q.F. (RF-22), etiqueta 80×45 con QR (RF-21) | Recetas versionadas, órdenes de producción, requisiciones |
| F4 Ventas y facturación | POS con imágenes (RF-23), paciente ≠ cliente (RF-24), nota de pedido / boleta / factura / cortesía (RF-25), SUNAT vía OSE detrás de un adaptador (RF-26), cotizaciones (RF-27), medios de pago mixtos (RF-28), caja por turno (RF-30), RENIEC/SUNAT con caché (RF-31) | Ventas, cobranza, caja |
| F5 Integraciones y gestión | WhatsApp (wa.me en v1, Cloud API después) (RF-32), conciliación bancaria (RF-29), incentivos a médicos (RF-33), dashboards y 24 reportes (RF-34) | Reportes, caja grande (cuentas) |
| F6 Salida | Migración de datos, UAT, capacitación, despliegue (RF-35) | Despliegue con Caddy y respaldos |

## 7. Decisiones pendientes del cliente (informe §16)

Medida real de la etiqueta (80 mm u 8.1 cm) · significado de "RP" y "ABJ" · tratamiento tributario
de la cortesía · proveedor OSE/PSE · proveedor de API RENIEC/SUNAT · bancos y pasarelas · sustancias
fiscalizadas · número de agencias, cajas e impresoras · vigencia por forma farmacéutica · marca del
sistema (Dermofarm con crédito de Esolutionsnet).
