import { useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Crud } from '@/ui/Crud';
import { CajasSeries } from './CajasSeries';

/**
 * Agencias de la empresa activa (RF-01): código de establecimiento SUNAT, dirección y el WhatsApp
 * que abrirá el QR de la etiqueta. Cada agencia nueva nace con su almacén de insumos y el de productos, sus series y su «Caja 1».
 */
export function Agencias() {
  const { empresa } = useApp();
  const [cajasDe, setCajasDe] = useState<{ id: string; nombre: string } | null>(null);
  return (<>
    <Crud
      titulo="Agencias"
      descripcion={`Establecimientos de ${empresa.nombre}. Cada usuario opera solo en sus agencias asignadas, con un rol por agencia.`}
      nombreExport="agencias"
      cargar={() => api('/agencias')}
      columnas={[
        { key: 'codigo', label: 'Código' },
        { key: 'nombre', label: 'Agencia' },
        { key: 'codigoSunat', label: 'Cód. SUNAT' },
        { key: 'direccion', label: 'Dirección' },
        { key: 'whatsapp', label: 'WhatsApp' },
        { key: 'usuarios', label: 'Usuarios', tipo: 'num' },
        { key: 'almacenes', label: 'Almacenes', tipo: 'num' },
        { key: 'principal', label: 'Principal' },
        { key: 'estado', label: 'Estado' },
      ]}
      nuevo={{ codigo: '', codigoSunat: '0000', nombre: '', direccion: '', ubigeo: '', telefono: '', whatsapp: '', email: '' }}
      campos={[
        { key: 'seccion1', label: 'Identificación', tipo: 'seccion' },
        { key: 'codigo', label: 'Código interno', requerido: true, max: 12, placeholder: 'A01', ayuda: 'Letras, números o guion (2 a 12).' },
        { key: 'codigoSunat', label: 'Código de establecimiento SUNAT', requerido: true, max: 4, placeholder: '0000', ayuda: '0000 = domicilio fiscal; los anexos tienen su propio código.' },
        { key: 'nombre', label: 'Nombre', requerido: true, max: 80, ancho: true, placeholder: 'Sede Miraflores' },
        { key: 'cajas', label: 'Puntos de atención', tipo: 'accion', texto: 'Cajas y series', icono: 'wallet', ancho: true, ayuda: 'Cuántas cajas atienden y con qué serie y número emiten. Se configura después de guardar la agencia.',
          alClic: (f) => setCajasDe({ id: String(f.id), nombre: String(f.nombre) }) },
        { key: 'seccion2', label: 'Ubicación y contacto', tipo: 'seccion' },
        { key: 'direccion', label: 'Dirección', max: 200, ancho: true },
        { key: 'ubigeo', label: 'Ubigeo', max: 6, placeholder: '150122' },
        { key: 'telefono', label: 'Teléfono', tipo: 'tel', max: 20 },
        { key: 'whatsapp', label: 'WhatsApp', tipo: 'tel', max: 15, placeholder: '51987654321', ayuda: 'Con código de país. Lo abre el QR de la etiqueta de cada preparación.' },
        { key: 'email', label: 'Correo', tipo: 'email', max: 160 },
        { key: 'estado', label: 'Estado', tipo: 'select', soloAlCrear: false, opciones: [{ valor: 'ACTIVA', texto: 'Activa' }, { valor: 'INACTIVA', texto: 'Inactiva' }],
          ayuda: 'Desactivar corta en el acto las sesiones abiertas en esa agencia. La principal no se desactiva.' },
      ]}
      crear={(d) => { const { estado: _e, ...resto } = d; return api('/agencias', { method: 'POST', body: resto }); }}
      editar={(id, d) => api(`/agencias/${id}`, { method: 'PATCH', body: d })}
      accionesFila={[{ etiqueta: 'Cajas y series', icono: 'wallet', onClick: (f) => setCajasDe({ id: String(f.id), nombre: String(f.nombre) }) }]}
    />
    {cajasDe && <CajasSeries agencia={cajasDe} onCerrar={() => setCajasDe(null)} />}
  </>);
}
