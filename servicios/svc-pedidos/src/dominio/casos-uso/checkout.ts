import { randomUUID } from 'node:crypto';
import { aCentimos } from '../dinero';
import {
  ConflictoError,
  PrecioNoCoincideError,
  ServicioNoDisponibleError,
  SolicitudInvalidaError,
} from '../errores';
import { log } from '../../observabilidad/log';
import { precioNoCoincide } from '../../observabilidad/metricas';
import type { Contacto, DireccionEntrega, Item, Pedido, Subpedido } from '../pedido';
import { subtotalDe } from '../pedido';
import type {
  CatalogoPreciosStock,
  CotizadorEnvios,
  RepositorioCarrito,
  RepositorioPedidos,
  ResultadoCobro,
  ServicioCobros,
  UnidadDeTrabajo,
} from '../puertos';
import { MAXIMO_ITEMS_CARRITO, validarCantidad, validarProductoId } from './carrito';

export interface ItemSolicitado {
  productoId: string;
  cantidad: number;
  precio?: string; // precio que vio el cliente: solo se usa para detectar cambios (ESC-PED-05)
}

export interface SolicitudCheckout {
  compradorId: string;
  idempotencyKey: string;
  direccionEntrega: DireccionEntrega;
  contacto: Contacto;
  items?: ItemSolicitado[]; // si no llegan, se usa el carrito guardado
}

export interface ResultadoCheckout {
  pedido: Pedido;
  cobro?: ResultadoCobro;
  repetido: boolean;
}

export interface DependenciasCheckout {
  catalogo: CatalogoPreciosStock;
  cotizador: CotizadorEnvios;
  cobros: ServicioCobros;
  carritos: RepositorioCarrito;
  pedidos: RepositorioPedidos;
  uow: UnidadDeTrabajo;
  distritoOrigen: string;
}

function validarSolicitud(s: SolicitudCheckout): void {
  if (!s.idempotencyKey.trim() || s.idempotencyKey.length > 100) {
    throw new SolicitudInvalidaError('Falta la cabecera Idempotency-Key');
  }
  if (!s.direccionEntrega?.distrito || !s.direccionEntrega?.direccion) {
    throw new SolicitudInvalidaError('direccionEntrega requiere distrito y direccion');
  }
  if (!s.contacto?.correo && !s.contacto?.telefono) {
    throw new SolicitudInvalidaError('contacto requiere correo o telefono');
  }
}

// Checkout (RF-PED-03 a RF-PED-05, ADR-PED-02): recalcula el precio con el Catálogo sin aceptar
// el precio del cliente, cotiza el envío por subpedido, crea el pedido con un subpedido por
// vendedor e inicia el cobro con Idempotency-Key = pedidoId. El resultado llega por eventos.
// ESC-PED-05 (Seguridad) · ADR-TAC-PED-05 (verificar integridad de mensajes) · DEC-42 (9.5,
// iteración 5): el monto se recalcula con el Catálogo y una diferencia se rechaza con 409.
export class Checkout {
  constructor(private readonly d: DependenciasCheckout) {}

  async ejecutar(s: SolicitudCheckout): Promise<ResultadoCheckout> {
    validarSolicitud(s);
    const existente = await this.d.pedidos.obtenerPorClave(s.compradorId, s.idempotencyKey);
    if (existente) {
      // Reintento del navegador o doble clic: mismo pedido; si el cobro no se llegó a iniciar, se reintenta
      const cobro =
        existente.estado === 'pendiente_pago' && !existente.cobroId
          ? await this.iniciarCobro(existente)
          : undefined;
      return { pedido: existente, cobro, repetido: true };
    }

    const solicitados = await this.itemsSolicitados(s);
    const pedido = await this.armarPedido(s, solicitados);
    try {
      await this.d.uow.ejecutar((tx) => tx.pedidos.crear(pedido));
    } catch (error) {
      // Una solicitud concurrente pudo confirmar la misma clave mientras consultábamos Catálogo.
      const ganador = await this.d.pedidos.obtenerPorClave(s.compradorId, s.idempotencyKey);
      if (!ganador) throw error;
      const cobro =
        ganador.estado === 'pendiente_pago' && !ganador.cobroId
          ? await this.iniciarCobro(ganador)
          : undefined;
      return { pedido: ganador, cobro, repetido: true };
    }
    const cobro = await this.iniciarCobro(pedido);
    await this.d.carritos.vaciar(s.compradorId);
    return { pedido, cobro, repetido: false };
  }

  private async itemsSolicitados(s: SolicitudCheckout): Promise<ItemSolicitado[]> {
    const items = s.items ?? (await this.d.carritos.obtener(s.compradorId));
    if (!Array.isArray(items) || items.length === 0) {
      throw new SolicitudInvalidaError('El pedido no tiene productos');
    }
    if (items.length > MAXIMO_ITEMS_CARRITO)
      throw new SolicitudInvalidaError('Demasiados productos');
    const productos = new Set<string>();
    for (const i of items) {
      if (!i || typeof i.productoId !== 'string')
        throw new SolicitudInvalidaError('Producto inválido');
      if (productos.has(i.productoId.toLowerCase()))
        throw new SolicitudInvalidaError('Producto repetido');
      productos.add(i.productoId.toLowerCase());
      validarProductoId(i.productoId);
      validarCantidad(i.cantidad);
    }
    return items;
  }

  private async armarPedido(s: SolicitudCheckout, solicitados: ItemSolicitado[]): Promise<Pedido> {
    const precios = await this.d.catalogo.consultar(solicitados.map((i) => i.productoId));
    const porVendedor = new Map<string, Item[]>();
    const diferencias: PrecioNoCoincideError['preciosVigentes'] = [];
    for (const sol of solicitados) {
      const vigente = precios.find((p) => p.productoId === sol.productoId);
      if (!vigente || vigente.estado === 'no_disponible') {
        throw new ConflictoError(`El producto ${sol.productoId} no está disponible`);
      }
      if (vigente.stockDisponible < sol.cantidad) {
        throw new ConflictoError(`Stock insuficiente para el producto ${sol.productoId}`);
      }
      const precioVigente = aCentimos(vigente.precio);
      if (sol.precio !== undefined && aCentimos(sol.precio) !== precioVigente) {
        // ESC-PED-05: el precio enviado por el cliente no coincide con el vigente
        diferencias.push({
          productoId: sol.productoId,
          precioEnviado: String(sol.precio),
          precioVigente: vigente.precio,
        });
        continue;
      }
      if (!vigente.vendedorId) {
        throw new ServicioNoDisponibleError('Catálogo no informó el vendedor del producto');
      }
      const items = porVendedor.get(vigente.vendedorId) ?? [];
      items.push({
        productoId: sol.productoId,
        cantidad: sol.cantidad,
        precioUnitarioCentimos: precioVigente,
      });
      porVendedor.set(vigente.vendedorId, items);
    }

    if (diferencias.length > 0) {
      // Se rechaza antes de crear nada: 0 pedidos y 0 cobros con un precio distinto al vigente
      precioNoCoincide.inc();
      log('warn', 'Precio enviado distinto al vigente; checkout rechazado', {
        evento: 'precio_no_coincide',
        compradorId: s.compradorId,
        diferencias,
      });
      throw new PrecioNoCoincideError(diferencias);
    }

    const pedidoId = randomUUID();
    const subpedidos: Subpedido[] = [];
    for (const [vendedorId, items] of porVendedor) {
      const cotizacion = await this.d.cotizador.cotizar(
        this.d.distritoOrigen,
        s.direccionEntrega.distrito,
        items.map((i) => ({ productoId: i.productoId, cantidad: i.cantidad })),
      );
      subpedidos.push({
        id: randomUUID(),
        pedidoId,
        vendedorId,
        estado: 'pendiente_pago',
        subtotalCentimos: subtotalDe(items),
        envioCentimos: cotizacion.costoCentimos,
        plazoDias: cotizacion.plazoDias,
        tarifaRespaldo: cotizacion.tarifaRespaldo === true,
        items,
      });
    }
    const subtotal = subpedidos.reduce((t, sp) => t + sp.subtotalCentimos, 0);
    const envio = subpedidos.reduce((t, sp) => t + sp.envioCentimos, 0);
    return {
      id: pedidoId,
      compradorId: s.compradorId,
      estado: 'pendiente_pago',
      idempotencyKey: s.idempotencyKey,
      direccionEntrega: s.direccionEntrega,
      contacto: s.contacto,
      subtotalCentimos: subtotal,
      envioCentimos: envio,
      totalCentimos: subtotal + envio,
      creadoEn: new Date(),
      subpedidos,
    };
  }

  private async iniciarCobro(pedido: Pedido): Promise<ResultadoCobro> {
    let cobro: ResultadoCobro;
    try {
      cobro = await this.d.cobros.iniciarCobro({
        pedidoId: pedido.id,
        compradorId: pedido.compradorId,
        montoCentimos: pedido.totalCentimos,
        subpedidos: pedido.subpedidos.map((sp) => ({
          subpedidoId: sp.id,
          vendedorId: sp.vendedorId,
          montoCentimos: sp.subtotalCentimos + sp.envioCentimos,
          items: sp.items.map((i) => ({ productoId: i.productoId, cantidad: i.cantidad })),
        })),
      });
    } catch (err) {
      // El pedido queda pendiente de pago; el cliente reintenta con la misma Idempotency-Key
      throw new ServicioNoDisponibleError(`No se pudo iniciar el cobro: ${String(err)}`);
    }
    await this.d.uow.ejecutar((tx) => tx.pedidos.asignarCobro(pedido.id, cobro.cobroId));
    pedido.cobroId = cobro.cobroId;
    return cobro;
  }
}
