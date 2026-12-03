import { exigirTexto, ReglaNegocioError, SolicitudInvalidaError } from './errores';
import { aSoles, calcularCosto, normalizarDistrito } from './modelo';
import type { UnidadDeTrabajo } from './puertos';

export interface Cotizacion {
  costo: string;
  moneda: 'PEN';
  plazoDias: number;
  courierId: string | null; // null si se usó la tarifa de respaldo
}

export function contarUnidades(items: unknown): number {
  if (!Array.isArray(items) || items.length === 0) {
    throw new SolicitudInvalidaError('items debe ser una lista con al menos un elemento');
  }
  let unidades = 0;
  for (const item of items) {
    const cantidad = (item as { cantidad?: unknown })?.cantidad;
    if (typeof cantidad !== 'number' || !Number.isInteger(cantidad) || cantidad < 1) {
      throw new SolicitudInvalidaError('Cada item debe tener una cantidad entera mayor que 0');
    }
    unidades += cantidad;
  }
  return unidades;
}

// RF-LOG-01: cotización con la tabla de tarifas propia, sin llamar al courier en línea
// (ESC-LOG-03, ADR-TAC-LOG-03). Si ningún courier cubre la ruta, se usa la tarifa de respaldo.
export class ServicioCotizacion {
  constructor(private readonly uow: UnidadDeTrabajo) {}

  async cotizar(solicitud: Record<string, unknown>): Promise<Cotizacion> {
    const origen = normalizarDistrito(exigirTexto(solicitud.distritoOrigen, 'distritoOrigen', 100));
    const destino = normalizarDistrito(
      exigirTexto(solicitud.distritoDestino, 'distritoDestino', 100),
    );
    const unidades = contarUnidades(solicitud.items);
    return this.uow.ejecutar(async (tx) => {
      const opciones = await tx.couriers.tarifas(origen, destino);
      if (opciones.length > 0) {
        const mejor = opciones
          .map((o) => ({ ...o, costo: calcularCosto(o.tarifa, unidades) }))
          .sort((a, b) => a.costo - b.costo || a.tarifa.plazoDias - b.tarifa.plazoDias)[0];
        return {
          costo: aSoles(mejor.costo),
          moneda: 'PEN',
          plazoDias: mejor.tarifa.plazoDias,
          courierId: mejor.courier.id,
        };
      }
      const respaldo = await tx.couriers.tarifaRespaldo(destino);
      if (!respaldo) throw new ReglaNegocioError(`Sin cobertura para el distrito ${destino}`);
      return {
        costo: aSoles(respaldo.costo),
        moneda: 'PEN',
        plazoDias: respaldo.plazoDias,
        courierId: null,
      };
    });
  }
}
