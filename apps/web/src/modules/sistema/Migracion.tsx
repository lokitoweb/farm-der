import { useApp } from '@/core/app-state';
import { api } from '@/core/api';
import { Encabezado, Tarjeta, TarjetaTitulo } from '@/ui/primitives';
import { Importar, type ResultadoImportacion } from '@/ui/Importar';
import { Icon } from '@/ui/icons';

type Resp = { creados?: unknown[]; aplicados?: unknown[]; errores: ResultadoImportacion['errores'] };
const enviar = (ruta: string) => async (filas: Array<Record<string, unknown>>): Promise<ResultadoImportacion> => {
  const r = await api<Resp>(ruta, { method: 'POST', body: { filas } });
  return { ok: (r.creados ?? r.aplicados ?? []).length, errores: r.errores };
};

/** Migración de datos (RF-34): plantillas Excel en orden. Cada fila pasa por el mismo alta manual del sistema. */
export function Migracion() {
  const { puede } = useApp();
  const pasos: Array<{ titulo: string; detalle: string; permiso: string; ruta: string; plantilla: Record<string, string | number>; numericas: string[] }> = [
    { titulo: '1. Catálogo: productos e insumos', detalle: 'La hoja «productos» del ingeniero tal cual (en Excel: Guardar como → CSV). PRODUCTOS TERMINADOS van a Productos (categoría «Por clasificar»); SUSTANCIA, BASE y ENVASE a Insumos. Precio 0 = pendiente, se completa después. Nombres repetidos se informan y no se duplican.', permiso: 'maestros.editar', ruta: '/migracion/catalogo',
      plantilla: { CODIGO: '1', PRODUCTO: 'LOCION CSP', PRECIO: 56, PESO: 0, 'APLICACIÓN': 'USO EXTERNO', 'TIPO INSUMO': 'BASE', 'maneja stock': 'no' }, numericas: ['PRECIO', 'PESO'] },
    { titulo: '2. Productos (plantilla detallada)', detalle: 'Catálogo de venta. La categoría debe existir (Maestros → Categorías). Afectación: Gravado, Exonerado o Inafecto.', permiso: 'maestros.editar', ruta: '/migracion/productos',
      plantilla: { Código: 'P001', Nombre: 'Protector solar FPS 50 60 ml', Categoría: 'Dermocosmética', Precio: 59.9, Unidad: 'UNIDAD', Tipo: 'TERMINADO', Marca: 'Marca', Laboratorio: 'Laboratorio',
        'Afectación IGV': 'Gravado', 'Requiere receta': 'NO', 'Registro sanitario': '', 'Principio activo': '' }, numericas: ['Precio'] },
    { titulo: '3. Fórmulas maestras', detalle: 'Una fila por componente; las filas con el mismo «Código fórmula» forman una fórmula. Los insumos se cargan antes en Maestros → Insumos (con su importador).', permiso: 'recetas.editar', ruta: '/migracion/formulas',
      plantilla: { 'Código fórmula': 'F001', Nombre: 'Crema despigmentante', Forma: 'CREMA', 'Unidad total': 'G', 'Cantidad base': 100, 'Vigencia meses': 6, Insumo: 'I001', Modo: 'PORCENTAJE', Valor: 4, 'Unidad componente': 'G', Activo: 'SI' }, numericas: ['Cantidad base', 'Vigencia meses', 'Valor'] },
    { titulo: '4. Médicos', detalle: 'CMP único (3 a 7 dígitos).', permiso: 'medicos.gestionar', ruta: '/migracion/medicos',
      plantilla: { CMP: '012345', Nombres: 'Ana', Apellidos: 'Pérez Ruiz', Especialidad: 'Dermatología', RNE: '', 'Centro de trabajo': '', Teléfono: '', WhatsApp: '51987654321', Email: '' }, numericas: [] },
    { titulo: '5. Pacientes', detalle: 'Sin «Consentimiento datos = SI» no se guardan alergias ni observaciones (Ley 29733). Los datos de salud se cifran al guardar.', permiso: 'pacientes.gestionar', ruta: '/migracion/pacientes',
      plantilla: { 'Tipo doc': 'DNI', 'Nro doc': '45678912', Nombres: 'Rosa', Apellidos: 'Torres Díaz', 'Fecha nacimiento': '05/03/1990', Sexo: 'F', Teléfono: '', WhatsApp: '51987654321', Email: '', Dirección: '',
        Alergias: '', Observaciones: '', 'Consentimiento datos': 'SI', 'Consentimiento WhatsApp': 'NO' }, numericas: [] },
    { titulo: '6. Stock inicial por lote', detalle: 'Una fila por lote y almacén (código del almacén: Almacén → Almacenes). Cargar el mismo lote dos veces no duplica el stock. Solo antes de empezar a operar.', permiso: 'inventario.mover', ruta: '/inventario/inicial',
      plantilla: { tipo: 'PRODUCTO', codigo: 'P001', cantidad: 24, costoUnitario: 18.5, lote: 'L2026-01', venceEn: '2027-12-31', almacen: 'ALM-02' }, numericas: ['cantidad', 'costoUnitario'] },
  ];
  return (
    <>
      <Encabezado titulo="Migración de datos" descripcion="Carga inicial desde Excel, en este orden. Las filas con error vuelven con su motivo y no frenan a las válidas; puedes corregir y volver a cargar el archivo." />
      <div className="pila">
        {pasos.map((p) => (
          <Tarjeta key={p.titulo}>
            <TarjetaTitulo titulo={p.titulo} subtitulo={p.detalle}
              accion={puede(p.permiso) ? <Importar boton="Importar" titulo={`Importar ${p.titulo.slice(3).toLowerCase()}`} descripcion={p.detalle} plantilla={p.plantilla} numericas={p.numericas} enviar={enviar(p.ruta)} />
                : <small className="t-muted"><Icon name="shield" size={12} /> Requiere {p.permiso}</small>} />
          </Tarjeta>
        ))}
      </div>
      <p className="field__ayuda" style={{ marginTop: 10 }}><Icon name="shield" size={12} /> Cada carga queda en la auditoría. Antes de salir a producción, cuadra el stock cargado contra el inventario físico (docs/MIGRACION.md).</p>
    </>
  );
}
