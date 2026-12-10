import { Compartimento, interpretarBusquedaBasica } from '../busqueda-basica';
import { aFicha, esVisible } from '../catalogo';
import type { UnidadDeTrabajo } from '../puertos';

// Búsqueda básica de respaldo (ESC-CAT-01, nivel 3 de la degradación en cascada;
// docs/busqueda/README.md). La llama solo svc-busqueda, por la API interna, cuando OpenSearch no
// responde y no tiene una copia del resultado en caché.
export const MAXIMO_BUSQUEDAS_SIMULTANEAS = 4;

export class BusquedaBasica {
  private readonly compartimento: Compartimento;

  constructor(
    private readonly uow: UnidadDeTrabajo,
    maximoSimultaneas = MAXIMO_BUSQUEDAS_SIMULTANEAS,
  ) {
    this.compartimento = new Compartimento(maximoSimultaneas);
  }

  async buscar(parametros: Record<string, unknown>) {
    const filtro = interpretarBusquedaBasica(parametros);
    // `ejecutar` (y no `leer`): la consulta va en una transacción de solo lectura para poder fijar
    // statement_timeout con SET LOCAL sin afectar a otras consultas del pool.
    const { total, productos } = await this.compartimento.ejecutar(() =>
      this.uow.ejecutar((tx) => tx.productos.buscarTexto(filtro)),
    );
    return {
      total,
      pagina: filtro.pagina,
      // Mismo formato que la exportación interna: svc-busqueda lo convierte con aDocumento()
      items: productos.map((p) => ({ ...aFicha(p), visible: esVisible(p) })),
    };
  }
}
