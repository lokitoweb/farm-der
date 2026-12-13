import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Crud } from '@/ui/Crud';

/** Médicos (RF-09): el CMP es único; el médico queda vinculado a recetas y ventas para la estadística de incentivos. */
export function Medicos() {
  const { puede } = useApp();
  const edita = puede('medicos.gestionar');
  return (
    <Crud
      titulo="Médicos"
      descripcion="Médicos que envían recetas. El CMP no se repite; es la base de la estadística de recetas e incentivos."
      nombreExport="medicos"
      cargar={async () => (await api<Array<Record<string, unknown>>>('/medicos')).map((m) => ({ ...m, nombre: `${m.apellidos} ${m.nombres}`.trim() }))}
      columnas={[
        { key: 'cmp', label: 'CMP' }, { key: 'nombre', label: 'Médico' }, { key: 'especialidad', label: 'Especialidad' },
        { key: 'centroTrabajo', label: 'Centro de trabajo' }, { key: 'telefono', label: 'Teléfono' }, { key: 'whatsapp', label: 'WhatsApp' },
        { key: 'estado', label: 'Estado' },
      ]}
      nuevo={{ cmp: '', nombres: '', apellidos: '', especialidad: 'Dermatología', rne: '', centroTrabajo: '', telefono: '', whatsapp: '', email: '', estado: 'ACTIVO' }}
      campos={[
        { key: 'cmp', label: 'CMP (Colegio Médico del Perú)', requerido: true, max: 7, placeholder: '012345' },
        { key: 'rne', label: 'RNE (especialista, opcional)', max: 15 },
        { key: 'nombres', label: 'Nombres', requerido: true, max: 80 },
        { key: 'apellidos', label: 'Apellidos', max: 80 },
        { key: 'especialidad', label: 'Especialidad', max: 80 },
        { key: 'centroTrabajo', label: 'Centro de trabajo', max: 120 },
        { key: 'telefono', label: 'Teléfono', tipo: 'tel', max: 30 },
        { key: 'whatsapp', label: 'WhatsApp', tipo: 'tel', max: 15, placeholder: '51987654321' },
        { key: 'email', label: 'Correo', tipo: 'email', max: 160 },
        { key: 'estado', label: 'Estado', tipo: 'select', opciones: [{ valor: 'ACTIVO', texto: 'Activo' }, { valor: 'INACTIVO', texto: 'Inactivo' }] },
      ]}
      crear={edita ? (d) => api('/medicos', { method: 'POST', body: d }) : undefined}
      editar={edita ? (id, d) => api(`/medicos/${id}`, { method: 'PATCH', body: d }) : undefined}
    />
  );
}
