# Dermofarm — Sistema integral de producción y comercialización

Dermofarm Dermofarmacia · Soluciones en Dermatología. Producción magistral, inventario por lotes,
recetas médicas, ventas y facturación electrónica, **multiempresa y multiagencia**, administrable por
roles y permisos.

Base: *Informe técnico v1.0 (Esolutionsnet, 11/12/2026)*. El análisis del informe, las correcciones
propuestas y el plan por fases están en [`docs/DERMOFARM-PLAN.md`](docs/DERMOFARM-PLAN.md).

---

## Instalación desde cero (desarrollo)

Requisitos: Node 22+, pnpm (`npm i -g pnpm`), Docker Desktop y, para compartir, `cloudflared`.

```bash
pnpm install
cp .env.example .env      # completa PGPASSWORD, JWT_SECRET, CONFIG_KEY, COOKIE_SECRET y SEED_CLAVE (valores aleatorios)
pnpm setup                # tokens de diseño + build del API + PostgreSQL en Docker + migraciones + semilla limpia
```

Luego, en dos terminales:

```bash
pnpm api                  # API en http://127.0.0.1:3021/api/v1
pnpm web                  # web en http://127.0.0.1:5190
```

Para trabajar a la par con el ingeniero (URL https pública temporal):

```bash
pnpm tunel                # imprime https://<algo>.trycloudflare.com
```

La web reenvía `/api` al API por el mismo origen, así que una sola URL sirve web y API sin CORS.
La URL del túnel rápido cambia cada vez que se reinicia; para una fija, crea un túnel con nombre en
tu cuenta de Cloudflare.

### Puertos (no chocan con otros proyectos de la máquina)

| Servicio | Puerto |
|---|---|
| PostgreSQL (contenedor `dermofarm-pg`, solo localhost) | 5435 |
| API de uso diario / API de pruebas | 3021 / 3022 |
| Web de uso diario / web de pruebas | 5190 / 5192 |

### Usuarios de la semilla

La base nace **limpia**: sin productos, ventas ni datos de ejemplo. La semilla solo crea un usuario
por rol en la agencia principal. Su contraseña es la de `SEED_CLAVE` en tu `.env` (no está en el
código).

| Usuario | Rol |
|---|---|
| `admin` | Administrador (empresas, agencias, usuarios, maestros, configuración) |
| `gerente` | Gerente (dashboards, reportes, aprobaciones, consolidado) |
| `qf` | Químico Farmacéutico (fórmulas, producción, calidad) |
| `preparador` | Preparador (órdenes de producción, sin costos) |
| `cajero` | Cajero / Vendedor (atención, ventas, cobros, caja) |
| `almacen` | Almacén (stock, lotes, compras) |
| `contador` | Contador (comprobantes, caja, reportes) |

En producción no hay semilla: el primer acceso se crea con
`SUPERADMIN_USUARIO=… SUPERADMIN_CLAVE=… pnpm --filter @dermofarm/api superadmin`.

---

## Multiempresa y multiagencia

- **Una base de datos por empresa (RUC).** La base principal (`dermofarm`) guarda el registro de
  empresas. El Administrador de la empresa principal crea empresas desde **Configuración y Seguridad →
  Empresas**: el sistema crea su base, aplica las migraciones y da de alta su primer Administrador.
  Los datos fiscales y de pacientes de dos razones sociales nunca comparten tablas.
- **El token decide la base.** Cada petición trabaja en la base de la empresa de su token; con
  peticiones simultáneas de varias empresas no hay cruce (lo verifica `tests/multiempresa.test.mjs`).
- **Agencias** (establecimientos SUNAT) dentro de cada empresa, cada una con sus almacenes.
- **Un rol por agencia.** Un usuario puede ser Cajero en una agencia y Almacén en otra. Al ingresar
  elige la agencia, y puede cambiarla desde la barra superior: cambian sus permisos y su menú.
- Suspender una empresa o desactivar una agencia corta en segundos las sesiones abiertas.

## Seguridad (heredada y verificada)

Argon2id, JWT de 15 min + refresco rotatorio en cookie HttpOnly con detección de reuso, TOTP por rol,
bloqueo por intentos, autorización en el servidor (lo que un rol no puede ver no se serializa) y
auditoría encadenada e inmutable (`GET /api/v1/auditoria/verificar`).

## Pruebas

```bash
pnpm db:seed:pruebas      # base dermofarm_test con datos de prueba (nunca la base diaria)
# levanta la API de pruebas (configuración "api-pruebas" del launch.json o el comando de tests/correr.mjs)
pnpm pruebas              # toda la suite contra la API de pruebas
node tests/correr.mjs tests/multiempresa.test.mjs
```

## Estructura

| Carpeta | Contenido |
|---|---|
| `apps/api` | API Fastify + PostgreSQL (migraciones en `db/migrations`, semillas en `db/`) |
| `apps/web` | Web React (responsive: PC, tablet de mostrador, móvil) |
| `apps/mobile` | App Flutter heredada (fuera del alcance de la fase 0) |
| `packages/tokens` | Diseño: colores, tipografía y sombras de Dermofarm (CSS y Dart) |
| `infra` | Docker Compose, Caddy, respaldos y despliegue ([`docs/17-DESPLIEGUE.md`](docs/17-DESPLIEGUE.md)) |
