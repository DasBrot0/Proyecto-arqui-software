import {
  BusquedaDegradadaError,
  claveConsulta,
  interpretarConsulta,
  interpretarLimite,
  MAXIMO_SIMILARES,
  MINIMO_SUGERENCIA,
  NoEncontradoError,
  SolicitudInvalidaError,
  sinEmbedding,
  type ConsultaBusqueda,
  type DocumentoProducto,
  type ResultadoBusqueda,
} from './busqueda';
import { intentarEmbedding, textoParaEmbedding, type ResultadoEmbedding } from './embeddings';
import type { EventoDominio } from './eventos';
import type {
  BusquedaRespaldo,
  CacheResultados,
  DocumentoCatalogo,
  FuenteCatalogo,
  GeneradorEmbeddings,
  IndiceProductos,
} from './puertos';

export interface DatosProductoActualizado {
  productoId: string;
  vendedorId: string;
  version: number;
  estado: string;
  eliminado?: boolean;
}

// Observador opcional del generador (métricas y logs los pone la composición)
export type ObservadorEmbeddings = (
  uso: 'indexacion' | 'consulta',
  resultado: ResultadoEmbedding,
  error?: unknown,
) => void;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function aDocumento(p: DocumentoCatalogo): DocumentoProducto {
  return {
    productoId: p.productoId,
    vendedorId: p.vendedorId,
    categoriaId: p.categoriaId,
    titulo: p.titulo,
    descripcion: p.descripcion,
    precio: Number(p.precio),
    estado: p.estado,
    unidadesVendidas: p.unidadesVendidas,
    version: p.version,
  };
}

export type NivelDegradacion = 'cache' | 'basico' | 'sin_respaldo';

// Degradación en cascada (ESC-CAT-01; docs/busqueda/README.md). Sin `cache` ni `respaldo`, la
// búsqueda se comporta como antes: 503 en cuanto OpenSearch no responde.
export interface OpcionesDegradacion {
  cache?: CacheResultados;
  respaldo?: BusquedaRespaldo;
  // Segundos que la web espera antes de volver a probar la búsqueda completa (los del interruptor)
  reintentarEn?: number;
  observar?: (nivel: NivelDegradacion, error?: unknown) => void;
}

export class Buscador {
  constructor(
    private readonly indice: IndiceProductos,
    private readonly generador?: GeneradorEmbeddings,
    private readonly observar: ObservadorEmbeddings = () => {},
    private readonly degradacion: OpcionesDegradacion = {},
  ) {}

  // Nivel 1 (OpenSearch) y, si no responde, la cascada: copia en caché → búsqueda básica → 503.
  async buscar(parametros: Record<string, unknown>): Promise<ResultadoBusqueda> {
    const consulta = interpretarConsulta(parametros);
    try {
      return await this.buscarCompleto(consulta);
    } catch (err) {
      if (!(err instanceof BusquedaDegradadaError)) throw err;
      return this.degradar(consulta, err);
    }
  }

  // Sin `modo` la búsqueda es la de siempre (solo texto). Con `modo=hibrido` se suma el embedding
  // del texto buscado; si el generador falla, la búsqueda híbrida usa solo texto (ESC-CAT-14).
  private async buscarCompleto(consulta: ConsultaBusqueda): Promise<ResultadoBusqueda> {
    if (consulta.modo === 'hibrido' && consulta.texto) {
      consulta.vector = await intentarEmbedding(this.generador, consulta.texto, (r, e) =>
        this.observar('consulta', r, e),
      );
    }
    const resultado = await this.indice.buscar(consulta);
    const completo: ResultadoBusqueda = {
      ...resultado,
      items: resultado.items.map(sinEmbedding),
      modo: 'completo',
    };
    // Cada resultado completo queda como «última copia buena» para el nivel 2. No se espera: la
    // caché nunca lanza y la respuesta no debe demorarse por ella.
    void this.degradacion.cache?.guardar(claveConsulta(consulta), completo);
    return completo;
  }

  private async degradar(
    consulta: ConsultaBusqueda,
    causa: BusquedaDegradadaError,
  ): Promise<ResultadoBusqueda> {
    const { cache, respaldo, reintentarEn, observar = () => {} } = this.degradacion;
    // Nivel 2: el mismo resultado completo de hace unos minutos (relevancia y conteos incluidos)
    const copia = await cache?.obtener(claveConsulta(consulta));
    if (copia) {
      observar('cache');
      return { ...copia.resultado, modo: 'cache', copiaDe: copia.guardadoEn, reintentarEn };
    }
    // Nivel 3: búsqueda básica sobre PostgreSQL (svc-catalogo)
    if (respaldo) {
      try {
        const basico = await respaldo.buscar(consulta);
        observar('basico');
        return {
          ...basico,
          items: basico.items.map(sinEmbedding),
          conteoPorCategoria: {},
          modo: 'basico',
          reintentarEn,
        };
      } catch (err) {
        observar('sin_respaldo', err);
        throw causa;
      }
    }
    // Nivel 4: 503 → la web muestra la navegación por categorías (comportamiento original)
    observar('sin_respaldo');
    throw causa;
  }

  // Autocompletado desde el tercer carácter (RF-CAT-13)
  async sugerir(prefijo: unknown): Promise<string[]> {
    const texto = typeof prefijo === 'string' ? prefijo.trim() : '';
    if (texto.length < MINIMO_SUGERENCIA) return [];
    return this.indice.sugerir(texto, 8);
  }

  // Productos similares (ADR-CAT-10): hasta 10, sin el propio producto ni los no disponibles
  async similares(productoId: string, limite: unknown): Promise<DocumentoProducto[]> {
    if (!UUID.test(productoId)) throw new SolicitudInvalidaError('productoId inválido');
    const n = interpretarLimite(limite, MAXIMO_SIMILARES);
    const items = await this.indice.similares(productoId, n);
    if (!items) throw new NoEncontradoError('Producto no encontrado en el índice');
    return items
      .filter((d) => d.productoId !== productoId && d.estado !== 'no_disponible')
      .slice(0, n)
      .map(sinEmbedding);
  }
}

// Indexador (pipe-and-filter): consume ProductoActualizado.v1 → trae el documento completo de
// svc-catalogo → arma el texto → calcula el embedding → indexa; si el producto ya no es visible,
// lo quita del índice. No necesita tabla de eventos procesados: la versión externa del documento
// hace que el efecto sea idempotente.
export class Indexador {
  constructor(
    private readonly indice: IndiceProductos,
    private readonly catalogo: FuenteCatalogo,
    private readonly generador?: GeneradorEmbeddings,
    private readonly observar: ObservadorEmbeddings = () => {},
  ) {}

  // Si el generador falla o tarda más de 2 s, el producto se indexa sin vector y se completa en su
  // siguiente actualización o en la reconstrucción.
  private async conEmbedding(documento: DocumentoProducto): Promise<DocumentoProducto> {
    const embedding = await intentarEmbedding(
      this.generador,
      textoParaEmbedding(documento),
      (r, e) => this.observar('indexacion', r, e),
    );
    return embedding ? { ...documento, embedding } : documento;
  }

  async productoActualizado(evento: EventoDominio<DatosProductoActualizado>): Promise<boolean> {
    const { productoId, version, eliminado } = evento.datos;
    if (eliminado) return this.indice.eliminar(productoId, version);
    const [producto] = await this.catalogo.porIds([productoId]);
    if (!producto || !producto.visible) {
      return this.indice.eliminar(productoId, Math.max(version, producto?.version ?? 0));
    }
    return this.indice.indexar(await this.conEmbedding(aDocumento(producto)));
  }

  // Reconstrucción del índice (RF-CAT-15) desde la exportación paginada de svc-catalogo; recalcula
  // los embeddings de a 8 en paralelo para no saturar el modelo.
  async reconstruir(tamano = 1000, paralelo = 8): Promise<number> {
    const catalogo = this.catalogo;
    const conEmbedding = (d: DocumentoProducto) => this.conEmbedding(d);
    async function* paginas() {
      for (let numero = 1; ; numero++) {
        const lote = await catalogo.pagina(numero, tamano);
        const visibles = lote.filter((p) => p.visible).map(aDocumento);
        const conVector: DocumentoProducto[] = [];
        for (let i = 0; i < visibles.length; i += paralelo) {
          conVector.push(...(await Promise.all(visibles.slice(i, i + paralelo).map(conEmbedding))));
        }
        if (conVector.length) yield conVector;
        if (lote.length < tamano) return;
      }
    }
    return this.indice.reconstruir(paginas());
  }
}
