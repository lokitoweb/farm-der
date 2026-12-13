# Checklist de salida a producción (RF-35)

Se firma por Gerencia y el Químico Farmacéutico responsable. Cada casilla tiene dueño y evidencia.

## Decisiones del cliente (bloquean la salida)
- [ ] Proveedor OSE/PSE elegido; **factura y boleta de prueba aceptadas** en su ambiente beta (Configuración → SUNAT).
- [ ] Proveedor de consulta DNI/RUC (o decidir «solo manual»).
- [ ] Umbral de identificación en boleta y tratamiento tributario de la cortesía, validados con el contador.
- [ ] Política de incentivos a médicos validada por Gerencia y el Q.F. (normativa sanitaria).
- [ ] Medida de la etiqueta y textos (RP, ABJ) confirmados con una impresión real.
- [ ] WhatsApp: seguir con wa.me o contratar la Cloud API (BSP, número y plantillas aprobadas).

## Datos
- [ ] Migración completa (docs/MIGRACION.md) y **acta de cuadre** contra el inventario físico.
- [ ] Series por agencia revisadas (B001/F001… y su correlativo inicial si se viene de otro sistema).
- [ ] Usuarios reales creados con su rol por agencia; usuarios de prueba desactivados.

## Seguridad
- [ ] `JWT_SECRET`, `CONFIG_KEY`, `COOKIE_SECRET`, `PEPPER`, `SEED_CLAVE` y claves de Postgres (`PGPASSWORD`, `APP_DB_PASSWORD`, `PROVISION_PGPASSWORD`) propios del servidor (nunca los de desarrollo). **`CONFIG_KEY` y `PEPPER` no se cambian después**: `CONFIG_KEY` cifra los datos de salud y `PEPPER` entra en el hash de las contraseñas; cambiarlos deja datos ilegibles y a nadie entrando.
- [ ] `MFA_OBLIGATORIO=true` (código de dos pasos).
- [ ] HTTPS con dominio propio (Caddy); el túnel de desarrollo apagado.
- [ ] Revisión de seguridad de ventas y gestión aplicada (tests/revision-seguridad.test.mjs en verde).

## Operación
- [ ] Prueba de carga: `node tests/carga.mjs` con 30 usuarios, p95 < 2 s y sin errores (último: p95 785 ms).
- [ ] Respaldo diario de **todas** las bases (matriz y cada empresa) y **una restauración probada** con `infra/backup/restore.sh`.
- [ ] Monitoreo de salud (`/api/v1/health`) y alerta si cae.
- [ ] Suite automática completa en verde en el commit que se despliega.

## Personas
- [ ] Capacitación por rol (docs/MANUAL-POR-ROL.md) en la empresa de pruebas.
- [ ] UAT: cada rol completa su flujo de punta a punta (receta → preparación → firma → etiqueta → venta → comprobante → cierre).
- [ ] Plan de contingencia: sin internet se vende con nota de pedido y se convierte al volver; el OSE reintenta solo.
- [ ] Soporte inicial: responsable y horario acordados.

Firmas: ____________________ Gerencia  ____________________ Q.F. responsable  Fecha: ___/___/______
