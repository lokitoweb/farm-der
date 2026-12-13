#!/bin/sh
# Bucle de respaldos: copia lógica diaria con retención y verificación.
# Un backup que nunca se restauró no es un backup: ver restore.sh y docs/17 §Restauración.
set -eu

RETENCION="${RETENCION_DIAS:-30}"
DESTINO=/backups

mkdir -p "$DESTINO"
echo "[backup] iniciando bucle · retención ${RETENCION} días"

while true; do
  # Al arrancar el stack, Postgres puede estar aún en su arranque inicial: se espera de verdad.
  until pg_isready -q; do sleep 3; done

  FECHA=$(date +%Y%m%d-%H%M%S)
  # Multiempresa: una base por empresa. Se respalda la matriz y todas las bases del registro (core.empresa);
  # antes solo salía la matriz y las demás empresas quedaban sin respaldo.
  BASES="$PGDATABASE $(psql -d "$PGDATABASE" -tAc "SELECT base_datos FROM core.empresa WHERE NOT matriz AND estado <> 'ERROR' AND base_datos <> '' ORDER BY 1" 2>/dev/null || true)"
  ESPERA=86400
  for BASE in $BASES; do
    ARCHIVO="$DESTINO/dermofarm-$BASE-$FECHA.sql.gz"
    echo "[backup] $ARCHIVO"
    # pg_dump escribe directo a un archivo (sin tubería): un fallo de pg_dump
    # no queda oculto detrás del código de salida de gzip (antes salían respaldos vacíos "ok").
    if pg_dump -d "$BASE" --no-owner --no-privileges --clean --if-exists -Fp -f "$ARCHIVO.tmp.sql" \
       && [ -s "$ARCHIVO.tmp.sql" ] \
       && gzip -9 -c "$ARCHIVO.tmp.sql" > "$ARCHIVO.tmp" \
       && gzip -t "$ARCHIVO.tmp" \
       && [ "$(gzip -cd "$ARCHIVO.tmp" | head -c 200 | wc -c)" -gt 0 ]; then
      mv "$ARCHIVO.tmp" "$ARCHIVO"
      rm -f "$ARCHIVO.tmp.sql"
      sha256sum "$ARCHIVO" > "$ARCHIVO.sha256"
      echo "[backup] ok $BASE $(du -h "$ARCHIVO" | cut -f1)"
    else
      echo "[backup] ERROR: falló el respaldo de $BASE; se reintenta en 5 minutos" >&2
      rm -f "$ARCHIVO.tmp" "$ARCHIVO.tmp.sql"
      ESPERA=300
    fi
  done

  # Retención por antigüedad
  find "$DESTINO" -name 'dermofarm-*.sql.gz' -mtime +"$RETENCION" -delete
  find "$DESTINO" -name 'dermofarm-*.sql.gz.sha256' -mtime +"$RETENCION" -delete

  sleep "$ESPERA"
done
