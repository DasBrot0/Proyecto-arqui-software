import type { EventoDominio } from '../../../dominio/eventos';
import { vendedorDeCuenta } from '../../../dominio/libro-mayor';
import type {
  Asiento,
  Cobro,
  Compensacion,
  Comprobante,
  Conciliacion,
  Liquidacion,
  Retencion,
  WebhookRechazado,
} from '../../../dominio/modelo';
import type { SaldoVendedor, Transaccion, UnidadDeTrabajo } from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';

interface Estado {
  cobros: Map<string, Cobro>;
  retenciones: Map<string, Retencion>;
  asientos: Asiento[];
  compensaciones: Map<string, Compensacion>;
  liquidaciones: Map<string, Liquidacion>;
  comprobantes: Map<string, Comprobante>;
  conciliaciones: Conciliacion[];
  comisiones: { categoria: string; tasa: number; vigenteDesde: Date }[];
  webhooksRechazados: WebhookRechazado[];
  outbox: EventoDominio[];
  procesados: Set<string>;
}

const copia = <T>(valor: T): T => structuredClone(valor);

// Almacén en memoria para pruebas y desarrollo sin Docker. Cada transacción trabaja sobre el
// estado y, si falla, lo restaura (mismo comportamiento todo-o-nada que PostgreSQL).
export class AlmacenPagosMemoria implements UnidadDeTrabajo {
  private estado: Estado = {
    cobros: new Map(),
    retenciones: new Map(),
    asientos: [],
    compensaciones: new Map(),
    liquidaciones: new Map(),
    comprobantes: new Map(),
    conciliaciones: [],
    comisiones: [],
    webhooksRechazados: [],
    outbox: [],
    procesados: new Set(),
  };
  private cola: Promise<unknown> = Promise.resolve();

  constructor(private readonly validador?: ValidadorEventos) {}

  get outbox(): EventoDominio[] {
    return this.estado.outbox;
  }
  get asientos(): Asiento[] {
    return this.estado.asientos;
  }
  get conciliaciones(): Conciliacion[] {
    return this.estado.conciliaciones;
  }
  eventosDeTipo(tipo: string): EventoDominio[] {
    return this.estado.outbox.filter((e) => e.tipo === tipo);
  }
  saldo(cuenta: string): number {
    return this.estado.asientos
      .flatMap((a) => a.movimientos)
      .filter((m) => m.cuenta === cuenta)
      .reduce((t, m) => t + m.montoCentimos, 0);
  }
  agregarComision(categoria: string, tasa: number, vigenteDesde: Date): void {
    this.estado.comisiones.push({ categoria, tasa, vigenteDesde });
  }

  ejecutar<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T> {
    // Las transacciones se serializan para emular el aislamiento de la base
    const resultado = this.cola.then(async () => {
      const respaldo = copia(this.estado);
      try {
        return await fn(this.transaccion());
      } catch (err) {
        this.estado = respaldo;
        throw err;
      }
    });
    this.cola = resultado.catch(() => undefined);
    return resultado;
  }

  private transaccion(): Transaccion {
    const e = () => this.estado;
    const validador = this.validador;
    return {
      cobros: {
        buscarPorClave: async (clave) =>
          copia([...e().cobros.values()].find((c) => c.idempotencyKey === clave) ?? null),
        buscarPorId: async (id) => copia(e().cobros.get(id) ?? null),
        buscarPorReferencia: async (ref) =>
          copia([...e().cobros.values()].find((c) => c.referenciaPasarela === ref) ?? null),
        crear: async (c) => {
          if ([...e().cobros.values()].some((x) => x.idempotencyKey === c.idempotencyKey)) {
            throw new Error('idempotency_key duplicada');
          }
          e().cobros.set(c.id, copia(c));
        },
        actualizar: async (c) => {
          const previo = e().cobros.get(c.id);
          e().cobros.set(
            c.id,
            copia({
              ...c,
              cargosEnviados: previo?.cargosEnviados ?? c.cargosEnviados,
              consultasEstado: previo?.consultasEstado ?? c.consultasEstado,
              sinRespuestaEn: previo?.sinRespuestaEn ?? c.sinRespuestaEn,
            }),
          );
        },
        buscarPorPedido: async (pedidoId) =>
          copia(
            [...e().cobros.values()]
              .filter((c) => c.pedidoId === pedidoId)
              .sort((a, b) => b.creadoEn.getTime() - a.creadoEn.getTime())[0] ?? null,
          ),
        recientes: async (limite) =>
          copia(
            [...e().cobros.values()]
              .sort((a, b) => b.creadoEn.getTime() - a.creadoEn.getTime())
              .slice(0, limite),
          ),
        sumarCargoEnviado: async (id) => {
          const c = e().cobros.get(id);
          if (c) c.cargosEnviados++;
        },
        sumarConsultaEstado: async (id) => {
          const c = e().cobros.get(id);
          if (c) c.consultasEstado++;
        },
        marcarSinRespuesta: async (id, ahora) => {
          const c = e().cobros.get(id);
          if (c) c.sinRespuestaEn ??= ahora;
        },
        pendientes: async (antesDe, limite) =>
          copia(
            [...e().cobros.values()]
              .filter(
                (c) => c.estado === 'pendiente' && c.creadoEn <= antesDe && !c.revisionManualDesde,
              )
              .slice(0, limite),
          ),
        confirmadosEntre: async (desde, hasta) =>
          copia(
            [...e().cobros.values()].filter(
              (c) => c.confirmadoEn && c.confirmadoEn >= desde && c.confirmadoEn < hasta,
            ),
          ),
      },
      retenciones: {
        crear: async (r) => void e().retenciones.set(r.id, copia(r)),
        porId: async (id) => copia(e().retenciones.get(id) ?? null),
        porSubpedido: async (id) =>
          copia([...e().retenciones.values()].find((r) => r.subpedidoId === id) ?? null),
        porPedido: async (id) =>
          copia([...e().retenciones.values()].filter((r) => r.pedidoId === id)),
        porCobro: async (id) =>
          copia([...e().retenciones.values()].filter((r) => r.cobroId === id)),
        actualizar: async (r) => void e().retenciones.set(r.id, copia(r)),
        liberables: async (ahora, limite) =>
          copia(
            [...e().retenciones.values()]
              .filter((r) => r.estado === 'RETENIDA' && r.reclamoHasta && r.reclamoHasta <= ahora)
              .slice(0, limite),
          ),
        marcarLiquidadas: async (vendedorId, liquidacionId) => {
          for (const r of e().retenciones.values()) {
            if (r.vendedorId === vendedorId && r.estado === 'LIBERADA' && !r.liquidacionId) {
              r.liquidacionId = liquidacionId;
            }
          }
        },
      },
      libro: {
        registrar: async (a) => void e().asientos.push(copia(a)),
        saldo: async (cuenta) => this.saldo(cuenta),
        vendedoresConSaldo: async (limite, despuesDe) => {
          const saldos = new Map<string, number>();
          for (const m of e().asientos.flatMap((a) => a.movimientos)) {
            if (!m.cuenta.startsWith('vendedor:')) continue;
            const id = vendedorDeCuenta(m.cuenta);
            saldos.set(id, (saldos.get(id) ?? 0) + m.montoCentimos);
          }
          return [...saldos]
            .filter(([id, saldo]) => saldo !== 0 && (despuesDe === null || id > despuesDe))
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .slice(0, limite)
            .map(([vendedorId, saldoCentimos]): SaldoVendedor => ({ vendedorId, saldoCentimos }));
        },
      },
      compensaciones: {
        registrar: async (c) => {
          const existe = [...e().compensaciones.values()].some(
            (x) => x.idempotencyKey === c.idempotencyKey,
          );
          if (existe) return false;
          e().compensaciones.set(c.id, copia(c));
          return true;
        },
        porId: async (id) => copia(e().compensaciones.get(id) ?? null),
        ejecutables: async (max, limite) =>
          copia(
            [...e().compensaciones.values()]
              .filter((c) => c.estado === 'PENDIENTE' && c.intentos < max)
              .slice(0, limite),
          ),
        listar: async (estado) =>
          copia([...e().compensaciones.values()].filter((c) => !estado || c.estado === estado)),
        actualizar: async (c) => void e().compensaciones.set(c.id, copia(c)),
        marcarEjecutada: async (id, reembolsoId, ahora) => {
          const c = e().compensaciones.get(id);
          if (!c || c.estado === 'EJECUTADA') return false;
          Object.assign(c, {
            estado: 'EJECUTADA',
            reembolsoPasarelaId: reembolsoId,
            ejecutadaEn: ahora,
          });
          return true;
        },
      },
      liquidaciones: {
        crear: async (l) => void e().liquidaciones.set(l.id, copia({ ...l, detalles: [] })),
        agregarDetalles: async (id, detalles) => {
          e()
            .liquidaciones.get(id)
            ?.detalles.push(...copia(detalles));
        },
        cerrar: async (id, total, vendedores) => {
          const l = e().liquidaciones.get(id);
          if (l) Object.assign(l, { estado: 'CERRADA', totalCentimos: total, vendedores });
        },
      },
      comprobantes: {
        crear: async (c) => void e().comprobantes.set(c.id, copia(c)),
        pendientes: async (max, limite) =>
          copia(
            [...e().comprobantes.values()]
              .filter((c) => c.estado !== 'EMITIDO' && c.intentos < max)
              .slice(0, limite),
          ),
        actualizar: async (c) => void e().comprobantes.set(c.id, copia(c)),
      },
      conciliaciones: {
        guardar: async (c) => void e().conciliaciones.push(copia(c)),
      },
      comisiones: {
        tasaVigente: async (categoria, fecha) =>
          e()
            .comisiones.filter((c) => c.categoria === categoria && c.vigenteDesde <= fecha)
            .sort((a, b) => b.vigenteDesde.getTime() - a.vigenteDesde.getTime())[0]?.tasa ?? null,
      },
      webhooksRechazados: {
        registrar: async (w) => {
          const lista = e().webhooksRechazados;
          lista.push(copia({ ...w, id: lista.length + 1 }));
        },
        recientes: async (limite) => copia([...e().webhooksRechazados].reverse().slice(0, limite)),
        totalesPorMotivo: async () => {
          const totales = { firma_invalida: 0, fuera_de_ventana: 0 };
          for (const w of e().webhooksRechazados) totales[w.motivo]++;
          return totales;
        },
      },
      outbox: {
        agregar: async (evento) => {
          validador?.validar(evento);
          e().outbox.push(copia(evento));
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
