import type { EventoDominio } from '../../../dominio/eventos';
import {
  esTransicionPermitida,
  type Courier,
  type EstadoComun,
  type Envio,
  type EstadoEnvio,
  type Tarifa,
} from '../../../dominio/modelo';
import type { OpcionTarifa, TxLogistica, UnidadDeTrabajo } from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';

// Los mismos datos iniciales que migraciones/001_logistica.sql
const DISTRITOS = [
  'miraflores',
  'san isidro',
  'santiago de surco',
  'lince',
  'cercado de lima',
  'ate',
  'callao',
  'san juan de lurigancho',
];
const PRECIOS: Record<string, [number, number, number]> = {
  'courier-rapido': [1000, 200, 1],
  'courier-andino': [1200, 150, 2],
  'courier-provincia': [900, 250, 3],
};
const EQUIVALENCIAS: Record<string, Record<string, EstadoComun>> = {
  'courier-rapido': {
    PICKED_UP: 'RECOGIDO',
    IN_TRANSIT: 'EN_TRANSITO',
    OUT_FOR_DELIVERY: 'EN_REPARTO',
    DELIVERED: 'ENTREGADO',
    FAILED_ATTEMPT: 'FALLIDO',
    RETURNED: 'DEVUELTO',
  },
  'courier-andino': {
    RECOLECTADO: 'RECOGIDO',
    EN_RUTA: 'EN_TRANSITO',
    EN_REPARTO: 'EN_REPARTO',
    ENTREGADO: 'ENTREGADO',
    NO_ENTREGADO: 'FALLIDO',
    DEVUELTO: 'DEVUELTO',
  },
  'courier-provincia': {
    '10': 'RECOGIDO',
    '20': 'EN_TRANSITO',
    '30': 'EN_REPARTO',
    '40': 'ENTREGADO',
    '50': 'FALLIDO',
    '60': 'DEVUELTO',
  },
};

interface Estado {
  couriers: Map<string, Courier>;
  cobertura: Set<string>; // `${courierId}|${distrito}`
  tarifas: Tarifa[];
  respaldo: Map<string, { costo: number; plazoDias: number }>;
  envios: Map<string, Envio>; // por subpedidoId
  historial: EstadoEnvio[];
  procesados: Set<string>;
  outbox: EventoDominio[];
}

function estadoInicial(): Estado {
  const couriers = new Map<string, Courier>([
    [
      'courier-rapido',
      { id: 'courier-rapido', nombre: 'Rápido Express', modoIntegracion: 'API', activo: true },
    ],
    [
      'courier-andino',
      { id: 'courier-andino', nombre: 'Andino Envíos', modoIntegracion: 'API', activo: true },
    ],
    [
      'courier-provincia',
      {
        id: 'courier-provincia',
        nombre: 'Provincia Cargo',
        modoIntegracion: 'ARCHIVO',
        activo: true,
      },
    ],
  ]);
  const cobertura = new Set<string>();
  for (const c of couriers.keys()) {
    for (const d of DISTRITOS) {
      if (c === 'courier-rapido' && (d === 'callao' || d === 'san juan de lurigancho')) continue;
      cobertura.add(`${c}|${d}`);
    }
  }
  const tarifas: Tarifa[] = [];
  for (const o of cobertura) {
    const [courierId, origen] = o.split('|');
    for (const d of DISTRITOS.filter((x) => cobertura.has(`${courierId}|${x}`))) {
      const [base, adicional, plazo] = PRECIOS[courierId];
      tarifas.push({
        courierId,
        distritoOrigen: origen,
        distritoDestino: d,
        tarifaBase: base,
        tarifaKgAdicional: adicional,
        plazoDias: plazo,
      });
    }
  }
  const respaldo = new Map(DISTRITOS.map((d) => [d, { costo: 1500, plazoDias: 3 }]));
  respaldo.set('arequipa', { costo: 2500, plazoDias: 5 });
  return {
    couriers,
    cobertura,
    tarifas,
    respaldo,
    envios: new Map(),
    historial: [],
    procesados: new Set(),
    outbox: [],
  };
}

// Unidad de trabajo en memoria (pruebas y desarrollo sin Docker); restaura el estado si fn falla.
export class AlmacenLogisticaMemoria implements UnidadDeTrabajo {
  estado: Estado = estadoInicial();

  constructor(private readonly validador?: ValidadorEventos) {}

  get eventos(): EventoDominio[] {
    return this.estado.outbox;
  }

  async ejecutar<T>(fn: (tx: TxLogistica) => Promise<T>): Promise<T> {
    const copia = structuredClone(this.estado);
    try {
      return await fn(this.tx());
    } catch (err) {
      this.estado = copia;
      throw err;
    }
  }

  private tx(): TxLogistica {
    const e = () => this.estado;
    const clon = <T>(v: T | undefined): T | null => (v ? structuredClone(v) : null);
    const opciones = (filtro: (t: Tarifa) => boolean): OpcionTarifa[] => {
      const mejores = new Map<string, OpcionTarifa>();
      for (const tarifa of e().tarifas.filter(filtro)) {
        const courier = e().couriers.get(tarifa.courierId)!;
        if (!courier.activo || !e().cobertura.has(`${courier.id}|${tarifa.distritoDestino}`))
          continue;
        const actual = mejores.get(courier.id);
        if (!actual || tarifa.tarifaBase < actual.tarifa.tarifaBase) {
          mejores.set(courier.id, { courier: { ...courier }, tarifa });
        }
      }
      return [...mejores.values()].sort((a, b) => a.tarifa.tarifaBase - b.tarifa.tarifaBase);
    };
    return {
      envios: {
        obtenerPorSubpedido: async (id) => clon(e().envios.get(id)),
        obtenerPorGuia: async (courierId, guia) =>
          clon([...e().envios.values()].find((v) => v.courierId === courierId && v.guia === guia)),
        listarPorPedido: async (pedidoId) =>
          [...e().envios.values()]
            .filter((v) => v.pedidoId === pedidoId)
            .map((v) => structuredClone(v)),
        pendientesDeGuia: async (limite) =>
          [...e().envios.values()]
            .filter((v) => v.estado === 'CREADO')
            .slice(0, limite)
            .map((v) => structuredClone(v)),
        guardar: async (envio) => void e().envios.set(envio.subpedidoId, structuredClone(envio)),
        agregarHistorial: async (h) => void e().historial.push(h),
        historial: async (envioId) => e().historial.filter((h) => h.envioId === envioId),
      },
      couriers: {
        obtener: async (id) => clon(e().couriers.get(id)),
        listar: async () => [...e().couriers.values()].map((c) => ({ ...c })),
        cambiarModo: async (id, modo) => {
          e().couriers.get(id)!.modoIntegracion = modo;
        },
        equivalencias: async (courierId) => new Map(Object.entries(EQUIVALENCIAS[courierId] ?? {})),
        transicionPermitida: async (origen, destino) => esTransicionPermitida(origen, destino),
        tarifas: async (origen, destino) =>
          opciones(
            (t) =>
              t.distritoOrigen === origen &&
              t.distritoDestino === destino &&
              e().cobertura.has(`${t.courierId}|${origen}`),
          ),
        candidatos: async (destino) => opciones((t) => t.distritoDestino === destino),
        tarifaRespaldo: async (distrito) => clon(e().respaldo.get(distrito)),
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
