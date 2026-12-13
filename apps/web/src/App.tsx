import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/layout/AppShell';
import { Gate } from '@/core/app-state';
import { Panel } from '@/modules/panel/Panel';
import { Dashboard } from '@/modules/gerencia/Dashboard';
import { Reportes } from '@/modules/gerencia/Reportes';
import { AnalisisPrecios, Almacenes, Categorias, Clientes, CostosIndirectos, Insumos, Productos, Proveedores } from '@/modules/maestros/Maestros';
import { Compras } from '@/modules/almacen/Compras';
import { Conteos } from '@/modules/almacen/Conteos';
import { Deudas } from '@/modules/almacen/Deudas';
import { PagosCostos } from '@/modules/almacen/PagosCostos';
import { Catalogos } from '@/modules/maestros/Catalogos';
import { ListasPrecio } from '@/modules/maestros/ListasPrecio';
import { CajaChica } from '@/modules/ventas/CajaChica';
import { CajaGrande } from '@/modules/ventas/CajaGrande';
import { Auditoria } from '@/modules/sistema/Auditoria';
import { Recetas } from '@/modules/maestros/Recetas';
import { Produccion } from '@/modules/produccion/Produccion';
import { Almacen } from '@/modules/almacen/Almacen';
import { Kardex } from '@/modules/almacen/Kardex';
import { Requisiciones } from '@/modules/almacen/Requisiciones';
import { Pedidos } from '@/modules/ventas/Pedidos';
import { Cobranza } from '@/modules/ventas/Cobranza';
import { Aprobaciones } from '@/modules/ventas/Aprobaciones';
import { AvisosClientes } from '@/modules/ventas/AvisosClientes';
import { Despacho } from '@/modules/ventas/Despacho';
import { Reclamos } from '@/modules/ventas/Reclamos';
import { Vencimientos } from '@/modules/almacen/Vencimientos';
import { Gastos } from '@/modules/ventas/Gastos';
import { Promociones } from '@/modules/ventas/Promociones';
import { HojaProduccion } from '@/modules/produccion/HojaProduccion';
import { PuntoEquilibrio } from '@/modules/gerencia/PuntoEquilibrio';
import { Catalogo } from '@/modules/cliente/Catalogo';
import { Usuarios } from '@/modules/seguridad/Usuarios';
import { Parametros } from '@/modules/seguridad/Parametros';
import { Periodos } from '@/modules/gerencia/Periodos';
import { SinAcceso } from '@/modules/seguridad/SinAcceso';
import { Perfil } from '@/modules/perfil/Perfil';
import { Configuracion } from '@/modules/sistema/Configuracion';
import { Roles } from '@/modules/sistema/Roles';
import { Empresas } from '@/modules/sistema/Empresas';
import { Agencias } from '@/modules/sistema/Agencias';
import { Pacientes } from '@/modules/clinica/Pacientes';
import { Medicos } from '@/modules/clinica/Medicos';
import { NuevaAtencion } from '@/modules/atencion/NuevaAtencion';
import { RecetasMedicas } from '@/modules/atencion/RecetasMedicas';
import { Transferencias } from '@/modules/almacen/Transferencias';
import { Formulas } from '@/modules/produccion/Formulas';
import { Preparaciones } from '@/modules/produccion/Preparaciones';
import { PuntoVenta } from '@/modules/ventas/PuntoVenta';
import { Comprobantes } from '@/modules/ventas/Comprobantes';
import { CajaTurno } from '@/modules/ventas/CajaTurno';
import { Cotizaciones } from '@/modules/ventas/Cotizaciones';
import { Incentivos } from '@/modules/gerencia/Incentivos';
import { Conciliacion } from '@/modules/finanzas/Conciliacion';
import { Migracion } from '@/modules/sistema/Migracion';

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate to="/panel" replace />} />
        <Route path="/panel" element={<Panel />} />

        <Route path="/gerencia/dashboard" element={<Gate permiso="dashboard.ver" siNo={<SinAcceso />}><Dashboard /></Gate>} />
        <Route path="/gerencia/reportes" element={<Gate permiso="reportes.ver" siNo={<SinAcceso />}><Reportes /></Gate>} />

        <Route path="/maestros/productos" element={<Gate permiso="maestros.ver" siNo={<SinAcceso />}><Productos /></Gate>} />
        <Route path="/maestros/insumos" element={<Gate permiso="maestros.ver" siNo={<SinAcceso />}><Insumos /></Gate>} />
        <Route path="/maestros/recetas" element={<Gate permiso="recetas.ver" siNo={<SinAcceso />}><Recetas /></Gate>} />

        <Route path="/produccion" element={<Gate permiso="produccion.ver" siNo={<SinAcceso />}><Produccion /></Gate>} />
        <Route path="/almacen" element={<Gate permiso="inventario.ver" siNo={<SinAcceso />}><Almacen /></Gate>} />
        <Route path="/almacen/requisiciones" element={<Gate permiso="requisiciones.atender" siNo={<SinAcceso />}><Requisiciones /></Gate>} />
        <Route path="/almacen/vencimientos" element={<Gate permiso="inventario.ver" siNo={<SinAcceso />}><Vencimientos /></Gate>} />
        <Route path="/almacen/kardex" element={<Gate permiso="inventario.ver" siNo={<SinAcceso />}><Kardex /></Gate>} />
        <Route path="/almacen/compras" element={<Gate permiso="compras.ver" siNo={<SinAcceso />}><Compras /></Gate>} />
        <Route path="/compras/deudas" element={<Gate permiso="deudas.ver" siNo={<SinAcceso />}><Deudas /></Gate>} />
        <Route path="/compras/pagos-costos" element={<Gate permiso="compras.pagar" siNo={<SinAcceso />}><PagosCostos /></Gate>} />
        <Route path="/caja" element={<Gate permiso="caja.abrir" siNo={<SinAcceso />}><CajaChica /></Gate>} />
        <Route path="/caja-grande" element={<Gate permiso="caja.grande.ver" siNo={<SinAcceso />}><CajaGrande /></Gate>} />
        <Route path="/almacen/conteos" element={<Gate permiso="inventario.ver" siNo={<SinAcceso />}><Conteos /></Gate>} />
        <Route path="/maestros/catalogos" element={<Gate permiso="maestros.editar" siNo={<SinAcceso />}><Catalogos /></Gate>} />
        <Route path="/maestros/listas-precio" element={<Gate permiso="maestros.editar" siNo={<SinAcceso />}><ListasPrecio /></Gate>} />
        <Route path="/maestros/almacenes" element={<Gate permiso="maestros.editar" siNo={<SinAcceso />}><Almacenes /></Gate>} />
        <Route path="/maestros/proveedores" element={<Gate permiso="proveedores.gestionar" siNo={<SinAcceso />}><Proveedores /></Gate>} />

        <Route path="/ventas/pedidos" element={<Gate permiso="pedidos.ver" siNo={<SinAcceso />}><Pedidos /></Gate>} />
        <Route path="/ventas/cobranza" element={<Gate permiso="cobranza.ver" siNo={<SinAcceso />}><Cobranza /></Gate>} />
        <Route path="/ventas/aprobaciones" element={<Gate permiso="descuentos.aprobar" siNo={<SinAcceso />}><Aprobaciones /></Gate>} />
        <Route path="/ventas/reclamos" element={<Gate permiso="reclamos.ver" siNo={<SinAcceso />}><Reclamos /></Gate>} />
        <Route path="/ventas/despacho" element={<Gate permiso="despacho.ver" siNo={<SinAcceso />}><Despacho /></Gate>} />
        <Route path="/ventas/gastos" element={<Gate permiso="gastos.registrar" siNo={<SinAcceso />}><Gastos /></Gate>} />
        <Route path="/ventas/promociones" element={<Gate permiso="promociones.gestionar" siNo={<SinAcceso />}><Promociones /></Gate>} />
        <Route path="/produccion/hoja" element={<Gate permiso="produccion.ver" siNo={<SinAcceso />}><HojaProduccion /></Gate>} />
        <Route path="/gerencia/punto-equilibrio" element={<Gate permiso="costos.ver" siNo={<SinAcceso />}><PuntoEquilibrio /></Gate>} />
        <Route path="/ventas/avisos" element={<Gate permiso="clientes.avisar" siNo={<SinAcceso />}><AvisosClientes /></Gate>} />
        <Route path="/catalogo" element={<Gate permiso="catalogo.ver" siNo={<SinAcceso />}><Catalogo /></Gate>} />
        <Route path="/seguridad/usuarios" element={<Gate permiso="usuarios.ver" siNo={<SinAcceso />}><Usuarios /></Gate>} />
        <Route path="/seguridad/parametros" element={<Gate permiso="parametros.gestionar" siNo={<SinAcceso />}><Parametros /></Gate>} />
        <Route path="/gerencia/periodos" element={<Gate permiso="periodos.cerrar" siNo={<SinAcceso />}><Periodos /></Gate>} />
        <Route path="/gerencia/analisis-precios" element={<Gate permiso="costos.ver" siNo={<SinAcceso />}><AnalisisPrecios /></Gate>} />

        <Route path="/maestros/categorias" element={<Gate permiso="maestros.editar" siNo={<SinAcceso />}><Categorias /></Gate>} />
        <Route path="/maestros/clientes" element={<Gate permiso="clientes.gestionar" siNo={<SinAcceso />}><Clientes /></Gate>} />
        <Route path="/maestros/cif" element={<Gate permiso="maestros.editar" siNo={<SinAcceso />}><CostosIndirectos /></Gate>} />
        <Route path="/sistema/auditoria" element={<Gate permiso="auditoria.ver" siNo={<SinAcceso />}><Auditoria /></Gate>} />
        <Route path="/perfil" element={<Perfil />} />
        <Route path="/sistema/roles" element={<Gate permiso="roles.gestionar" siNo={<SinAcceso />}><Roles /></Gate>} />
        <Route path="/ventas/pos" element={<Gate permiso="pos.vender" siNo={<SinAcceso />}><PuntoVenta /></Gate>} />
        <Route path="/ventas/comprobantes" element={<Gate permiso="comprobantes.ver" siNo={<SinAcceso />}><Comprobantes /></Gate>} />
        <Route path="/ventas/cotizaciones" element={<Gate permiso="cotizaciones.ver" siNo={<SinAcceso />}><Cotizaciones /></Gate>} />
        <Route path="/gerencia/incentivos" element={<Gate permiso="incentivos.ver" siNo={<SinAcceso />}><Incentivos /></Gate>} />
        <Route path="/finanzas/conciliacion" element={<Gate permiso="conciliacion.ver" siNo={<SinAcceso />}><Conciliacion /></Gate>} />
        <Route path="/sistema/migracion" element={<Gate permiso="maestros.editar" siNo={<SinAcceso />}><Migracion /></Gate>} />
        <Route path="/caja/turnos" element={<Gate permiso="caja.turno" siNo={<SinAcceso />}><CajaTurno /></Gate>} />
        <Route path="/produccion/formulas" element={<Gate permiso="recetas.ver" siNo={<SinAcceso />}><Formulas /></Gate>} />
        <Route path="/produccion/preparaciones" element={<Gate permiso="produccion.ver" siNo={<SinAcceso />}><Preparaciones /></Gate>} />
        <Route path="/atencion" element={<Gate permiso="recetas_medicas.registrar" siNo={<SinAcceso />}><NuevaAtencion /></Gate>} />
        <Route path="/atencion/recetas" element={<Gate permiso="recetas_medicas.ver" siNo={<SinAcceso />}><RecetasMedicas /></Gate>} />
        <Route path="/almacen/transferencias" element={<Gate permiso="transferencias.ver" siNo={<SinAcceso />}><Transferencias /></Gate>} />
        <Route path="/maestros/pacientes" element={<Gate permiso="pacientes.ver" siNo={<SinAcceso />}><Pacientes /></Gate>} />
        <Route path="/maestros/medicos" element={<Gate permiso="medicos.ver" siNo={<SinAcceso />}><Medicos /></Gate>} />
        <Route path="/sistema/empresas" element={<Gate permiso="empresas.gestionar" siNo={<SinAcceso />}><Empresas /></Gate>} />
        <Route path="/sistema/agencias" element={<Gate permiso="agencias.gestionar" siNo={<SinAcceso />}><Agencias /></Gate>} />
        <Route path="/sistema/configuracion" element={<Gate permiso="config.gestionar" siNo={<SinAcceso />}><Configuracion /></Gate>} />

        <Route path="*" element={<Navigate to="/panel" replace />} />
      </Route>
    </Routes>
  );
}
