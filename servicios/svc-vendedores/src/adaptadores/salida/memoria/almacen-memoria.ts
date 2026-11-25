import type { EventoDominio } from '../../../dominio/eventos';
import type {
  Disputa,
  MensajeDisputa,
  Resena,
  Reputacion,
  SubpedidoEntregado,
  Vendedor,
} from '../../../dominio/modelo';
import type { TxVendedores, UnidadDeTrabajo } from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';

interface Estado {
  vendedores: Map<string, Vendedor>;
  entregas: Map<string, SubpedidoEntregado>;
  resenas: Map<string, Resena>;
  reputacion: Map<string, Reputacion>;
  disputas: Map<string, Disputa>;
  mensajes: MensajeDisputa[];
  procesados: Set<string>;
  outbox: EventoDominio[];
}

// Unidad de trabajo en memoria para pruebas y desarrollo sin Docker. Si fn falla, se restaura
// la copia previa del estado (equivalente a ROLLBACK).
export class AlmacenVendedoresMemoria implements UnidadDeTrabajo {
  estado: Estado = {
    vendedores: new Map(),
    entregas: new Map(),
    resenas: new Map(),
    reputacion: new Map(),
    disputas: new Map(),
    mensajes: [],
    procesados: new Set(),
    outbox: [],
  };

  constructor(private readonly validador?: ValidadorEventos) {}

  get eventos(): EventoDominio[] {
    return this.estado.outbox;
  }

  async ejecutar<T>(fn: (tx: TxVendedores) => Promise<T>): Promise<T> {
    const copia = structuredClone(this.estado);
    try {
      return await fn(this.tx());
    } catch (err) {
      this.estado = copia;
      throw err;
    }
  }

  private tx(): TxVendedores {
    const e = () => this.estado;
    const clon = <T>(v: T | undefined): T | null => (v ? structuredClone(v) : null);
    return {
      vendedores: {
        obtener: async (id) => clon(e().vendedores.get(id)),
        obtenerPorIndice: async (indice) =>
          clon([...e().vendedores.values()].find((v) => v.documentoIndice === indice)),
        guardar: async (v) => void e().vendedores.set(v.id, structuredClone(v)),
        pendientesDeVerificacion: async (ahora, limite) =>
          [...e().vendedores.values()]
            .filter(
              (v) =>
                v.estado === 'PENDIENTE' &&
                v.proximoIntentoEn !== null &&
                v.proximoIntentoEn <= ahora,
            )
            .slice(0, limite)
            .map((v) => structuredClone(v)),
        listarPorEstado: async (estado) =>
          [...e().vendedores.values()].filter((v) => v.estado === estado),
      },
      entregas: {
        obtener: async (id) => clon(e().entregas.get(id)),
        guardar: async (entrega) => void e().entregas.set(entrega.subpedidoId, entrega),
      },
      resenas: {
        existeParaSubpedido: async (id) =>
          [...e().resenas.values()].some((r) => r.subpedidoId === id),
        guardar: async (r) => void e().resenas.set(r.id, r),
        listarPorVendedor: async (vendedorId, limite) =>
          [...e().resenas.values()].filter((r) => r.vendedorId === vendedorId).slice(0, limite),
      },
      reputacion: {
        obtener: async (id) => clon(e().reputacion.get(id)),
        sumar: async (vendedorId, calificacion) => {
          const actual = e().reputacion.get(vendedorId) ?? { vendedorId, cantidad: 0, suma: 0 };
          const nueva = {
            vendedorId,
            cantidad: actual.cantidad + 1,
            suma: actual.suma + calificacion,
          };
          e().reputacion.set(vendedorId, nueva);
          return { ...nueva };
        },
      },
      disputas: {
        obtener: async (id) => clon(e().disputas.get(id)),
        abiertaParaSubpedido: async (subpedidoId) =>
          clon(
            [...e().disputas.values()].find(
              (d) => d.subpedidoId === subpedidoId && d.estado === 'ABIERTA',
            ),
          ),
        guardar: async (d) => void e().disputas.set(d.id, structuredClone(d)),
        listarPorEstado: async (estado) =>
          [...e().disputas.values()].filter((d) => d.estado === estado),
        agregarMensaje: async (m) => void e().mensajes.push(m),
        mensajes: async (disputaId) => e().mensajes.filter((m) => m.disputaId === disputaId),
      },
      outbox: {
        agregar: async (evento) => {
          this.validador?.validar(evento);
          e().outbox.push(evento);
        },
      },
      eventos: {
        registrar: async (eventId) => {
          if (e().procesados.has(eventId)) return false;
          e().procesados.add(eventId);
          return true;
        },
      },
    };
  }
}
