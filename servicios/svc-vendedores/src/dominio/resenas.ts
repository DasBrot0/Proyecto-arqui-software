import { randomUUID } from 'node:crypto';
import type { EventoDominio } from './eventos';
import {
  ConflictoError,
  exigirUuid,
  NoEncontradoError,
  ReglaNegocioError,
  SolicitudInvalidaError,
} from './errores';
import { promedio, type Resena } from './modelo';
import { sinCache, type CachePerfiles, type UnidadDeTrabajo } from './puertos';

export interface DatosEntregaConfirmada {
  subpedidoId: string;
  pedidoId: string;
  vendedorId: string;
  compradorId?: string;
  entregadoEn: string;
}

export class ServicioResenas {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly reloj: () => Date = () => new Date(),
    private readonly cache: CachePerfiles = sinCache,
  ) {}

  // Adaptar la interfaz (ADR-TAC-VEN-08): EntregaConfirmada -> «subpedido habilitado para reseña».
  // Idempotente: el eventId se registra en la misma transacción.
  async registrarEntrega(evento: EventoDominio): Promise<boolean> {
    const datos = evento.datos as unknown as DatosEntregaConfirmada;
    return this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return false;
      await tx.entregas.guardar({
        subpedidoId: datos.subpedidoId,
        pedidoId: datos.pedidoId,
        vendedorId: datos.vendedorId,
        compradorId: datos.compradorId ?? null,
        entregadoEn: new Date(datos.entregadoEn),
      });
      return true;
    });
  }

  // RF-VEN-05: solo compras reales (subpedido entregado), una reseña por subpedido.
  // La reseña y el agregado de reputación se guardan juntos (ADR-VEN-05).
  async registrar(compradorId: string, solicitud: Record<string, unknown>) {
    const subpedidoId = exigirUuid(solicitud.subpedidoId, 'subpedidoId');
    const calificacion = solicitud.calificacion;
    if (
      typeof calificacion !== 'number' ||
      !Number.isInteger(calificacion) ||
      calificacion < 1 ||
      calificacion > 5
    ) {
      throw new SolicitudInvalidaError('calificacion debe ser un entero de 1 a 5');
    }
    const comentario = typeof solicitud.comentario === 'string' ? solicitud.comentario.trim() : '';
    if (comentario.length > 1000) {
      throw new SolicitudInvalidaError('comentario admite como máximo 1000 caracteres');
    }
    const resultado = await this.uow.ejecutar(async (tx) => {
      const entrega = await tx.entregas.obtener(subpedidoId);
      if (!entrega) {
        throw new ReglaNegocioError('Solo se puede reseñar un subpedido entregado');
      }
      // ESC-VEN-06 (bloqueo al escribir): solo el comprador del subpedido reseña. Si el evento
      // EntregaConfirmada no trajo compradorId no se puede comprobar quién compró, así que se
      // rechaza (falla cerrada). En ambos casos se responde 404 para no revelar el subpedido.
      if (!entrega.compradorId || entrega.compradorId !== compradorId) {
        throw new NoEncontradoError('Subpedido no encontrado');
      }
      if (await tx.resenas.existeParaSubpedido(subpedidoId)) {
        throw new ConflictoError('El subpedido ya tiene una reseña');
      }
      const resena: Resena = {
        id: randomUUID(),
        subpedidoId,
        vendedorId: entrega.vendedorId,
        compradorId,
        calificacion,
        comentario,
        creadaEn: this.reloj(),
      };
      await tx.resenas.guardar(resena);
      const reputacion = await tx.reputacion.sumar(entrega.vendedorId, calificacion);
      return {
        resena,
        reputacion: { promedio: promedio(reputacion), cantidad: reputacion.cantidad },
      };
    });
    // La nueva reseña cambia la reputación: se invalida el perfil en caché (ADR-TAC-VEN-03)
    await this.cache.invalidar(`vendedor:perfil:${resultado.resena.vendedorId}`);
    return resultado;
  }

  async listar(vendedorId: string) {
    return this.uow.ejecutar((tx) => tx.resenas.listarPorVendedor(vendedorId, 50));
  }
}
