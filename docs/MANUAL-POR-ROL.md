# Dermofarm · Manual por rol

Guía corta para la capacitación. Lo que cada persona ve en el menú depende de los permisos de su rol en su
agencia (Configuración y Seguridad → Roles y permisos). Arriba a la derecha se cambia de agencia.

## Cajero / Vendedor
1. **Abrir turno** (Ventas y Caja → Punto de venta): indica el sencillo inicial. Sin turno no se vende.
2. **Vender**: busca por nombre, marca o código, o usa el lector de barras (Enter). F4 busca, F2 cobra.
   - **Receta** (pestaña «Receta»): escribe el DNI o el nombre del paciente (o de quien trae al menor). Si no existe, regístralo ahí
     mismo. «Crear receta» pide base y cantidad, 1 a 4 sustancias con su %, envase y precio; al registrarla entra sola a la venta.
     Si ya vino antes, «Replicar» en su historial copia la receta y puedes cambiar el precio. «Descartar» quita una mal digitada.
   - La receta es del paciente; el comprobante puede ir a clientes varios, a él («Usar datos del paciente»), al apoderado o a una empresa.
   - Al registrar, la etiqueta se abre sola. Si tu rol tiene «Aprobar recetas» (Roles y permisos → Recetas médicas) la imprimes en ese momento;
     si no, puedes cobrarla, pero la impresión y la entrega esperan a que alguien con ese permiso la apruebe o la firme.
   - ¿El médico no está en la lista? «Nuevo médico», ahí mismo en la receta: con su CMP y nombre queda guardado y elegido.
   - **Lista** o **Cuadros**: los productos se ven en lista o en cuadros con su imagen (en Cuadros, el botón de la cámara la sube; también en Maestros → Productos, al abrir el producto). Cada computadora recuerda su vista.
   - Comprobante: Boleta (desde S/ 700 pide documento), Factura (RUC, razón social y dirección), Nota de pedido
     (interna, se convierte después) o Cortesía (solo con permiso).
   - Pago mixto: agrega medios; Yape, Plin, tarjeta y transferencia piden el número de operación.
3. **Cotizaciones**: Ventas y Caja → Cotizaciones → Nueva. Envíala por WhatsApp o imprímela; cuando el cliente
   acepta, «Vender en el POS» carga el carrito.
4. **Cerrar turno** (Caja por turno): cuenta lo que tienes por medio de pago; si hay diferencia, explícala.

## Químico Farmacéutico (Q.F.)
1. **Recetas**: se crean en el punto de venta (pestaña «Receta»); Atención → Recetas médicas sirve para consultarlas o registrar una de productos.
2. **Preparaciones**: el preparador registra el consumo; la receta la aprueba quien tenga «Aprobar recetas» o la firma el Q.F. con su checklist. La producción anticipada la firma con su clave quien tenga la casilla «Firmar preparaciones». Firme quien firme, la etiqueta sale con el químico responsable (Parámetros → etiqueta_qf_responsable).
3. **Etiqueta** 80 × 45 mm: se imprime desde la preparación aprobada (la reimpresión queda auditada). Las letras junto al RP son el
   precio; la clave se cambia en Parámetros → etiqueta_clave_precio.
4. **Avisar por WhatsApp** que está lista (solo si el paciente lo autorizó).
5. **Fórmulas maestras** (Producción → Fórmulas): cada cambio crea una versión nueva; las anteriores quedan archivadas.

## Preparador
Producción → Preparaciones: inicia la preparación, registra cantidades reales y lotes consumidos y la deja
«preparada» para la verificación del Q.F.

## Almacén
Compras de productos terminados e insumos con verificación, transferencias entre agencias (salida y recepción), conteos, lotes y vencimientos
(Reportes → F-11). El stock de cada agencia sale de sus propios almacenes.

## Gerente
- Reportes → grupo **Farmacia** (F-01 a F-24), con filtro por agencia; Excel y PDF.
- **Médicos e incentivos**: aprueba los incentivos que otra persona calculó (quien calcula o escribe la regla no aprueba).
- Anula ventas del POS (emite la nota de crédito); la devolución sale de su propio turno de caja.

## Contador
Comprobantes y su estado SUNAT (reenvío de pendientes o rechazados), libro de ventas (F-15), cierres de caja
(F-14) y **conciliación bancaria** (Finanzas → Conciliación): importa el extracto, revisa lo pendiente y concilia a mano.

## Administrador
Agencias con sus cajas y series, usuarios y su rol por agencia, parámetros (IGV, umbral de boleta, descuento máximo,
vigencias), maestros, migración de datos, auditoría y toda la operación.

## Superadministrador
Todo lo anterior y, solo él, lo técnico: Empresas, Roles y permisos, Configuración (marca, correo, SUNAT, RENIEC,
plantillas de WhatsApp, app móvil) y cuántas cajas puede tener cada agencia. Su usuario se crea o se recupera en el servidor
con `dist/db/superadmin.js` (docs/17-DESPLIEGUE.md).

## Modo de pruebas
Para capacitar sin tocar la operación real, crea una **empresa de pruebas** (Configuración → Empresas): tiene su
propia base de datos. Con el proveedor de facturación en «Simulado», nada llega a SUNAT.
