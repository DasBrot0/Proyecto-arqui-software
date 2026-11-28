import type {
  LlamadaHerramienta,
  RespuestaModelo,
  ResultadoHerramienta,
  SolicitudModelo,
} from '../../../dominio/modelo';
import type { ModeloLenguaje } from '../../../dominio/puertos';

// Adaptador simulado y determinista de ModeloLenguaje (MODELO_LENGUAJE=simulado) para local,
// demo y pruebas: elige las herramientas a partir del mensaje con reglas fijas, de modo que el
// flujo completo (MCP, búsqueda híbrida, validación) funciona sin AWS. Mismo mensaje y mismos
// resultados de herramientas → misma respuesta.
//
// Estrategia (un turno por paso, como haría un agente real):
//  1. «similares a <uuid>» → productos_similares; «categorías» → listar_categorias; si no,
//     buscar_productos con el texto sin palabras vacías y el presupuesto como filtro de precio.
//  2. Sin resultados y con varias palabras → reformula con la palabra más larga (una vez).
//  3. Con resultados → obtener_producto de los 2 primeros (precio y stock vigentes).
//  4. Responde con el JSON final: hasta 3 productos disponibles con su motivo.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const NUMERO = '(?:s\\/\\.?\\s*)?(\\d+(?:[.,]\\d{1,2})?)';
const PRECIO_MAXIMO = new RegExp(
  `(?:menos de|hasta|m[aá]ximo|por debajo de|no m[aá]s de|no mayor a|<)\\s*${NUMERO}`,
  'i',
);
const PRECIO_MINIMO = new RegExp(`(?:m[aá]s de|desde|m[ií]nimo|por encima de|>)\\s*${NUMERO}`, 'i');
const PALABRAS_VACIAS = new Set(
  (
    'a al algo algun alguna alguno and busco buscando con cual cuales de del dame el en es esta ' +
    'este estoy favor hay la las lo los me mi muestrame necesito o para por porfa porfavor puedes ' +
    'que quiero recomienda recomiendas recomiendame regalo regalar se si sin soles su sus te tienes ' +
    'tu un una unas uno unos y ya s precio barato barata'
  ).split(' '),
);

interface ProductoResultado {
  productoId: string;
  titulo: string;
  precio: number;
  estado: string;
}

const numero = (m: RegExpMatchArray | null) => (m ? Number(m[1].replace(',', '.')) : undefined);

export function interpretarMensaje(mensaje: string) {
  let resto = mensaje;
  const max = resto.match(PRECIO_MAXIMO);
  if (max) resto = resto.replace(max[0], ' ');
  const min = resto.match(PRECIO_MINIMO);
  if (min) resto = resto.replace(min[0], ' ');
  const palabras = resto
    .toLowerCase()
    .replace(UUID, ' ')
    .replace(/s\/\.?/g, ' ')
    .split(/[^a-záéíóúüñ0-9]+/i)
    .filter((p) => p && !PALABRAS_VACIAS.has(p) && !/^\d+$/.test(p));
  return {
    texto: palabras.slice(0, 6).join(' ') || mensaje.trim().slice(0, 100),
    precioMax: numero(max),
    precioMin: numero(min),
    productoId: mensaje.match(UUID)?.[0]?.toLowerCase(),
  };
}

function parsear<T>(r: ResultadoHerramienta): T | undefined {
  if (r.esError) return undefined;
  try {
    return JSON.parse(r.contenido) as T;
  } catch {
    return undefined;
  }
}

export class ModeloSimulado implements ModeloLenguaje {
  private secuencia = 0;

  async conversar(s: SolicitudModelo): Promise<RespuestaModelo> {
    const primero = s.mensajes.find((m) => m.rol === 'usuario');
    const mensaje = primero && primero.rol === 'usuario' ? primero.texto : '';
    const llamadas = s.mensajes.flatMap((m) => (m.rol === 'asistente' ? m.llamadas : []));
    const resultados = s.mensajes.flatMap((m) => (m.rol === 'herramientas' ? m.resultados : []));
    const disponibles = new Set(s.herramientas.map((h) => h.nombre));
    const intencion = interpretarMensaje(mensaje);
    const tokens = { tokensEntrada: JSON.stringify(s.mensajes).length >> 2, tokensSalida: 0 };

    const pedir = (nombre: string, argumentos: Record<string, unknown>): RespuestaModelo => ({
      texto: '',
      llamadas: [{ id: `sim-${++this.secuencia}`, nombre, argumentos }],
      ...tokens,
    });
    const pedirVarias = (ls: Omit<LlamadaHerramienta, 'id'>[]): RespuestaModelo => ({
      texto: '',
      llamadas: ls.map((l) => ({ ...l, id: `sim-${++this.secuencia}` })),
      ...tokens,
    });
    const final = (respuesta: string, productos: { productoId: string; motivo: string }[]) => ({
      texto: JSON.stringify({ respuesta, productos }),
      llamadas: [],
      ...tokens,
    });

    // Paso 1: primera herramienta según la intención
    if (s.permitirHerramientas && llamadas.length === 0) {
      if (intencion.productoId && /similar|parecid|alternativ|como este/i.test(mensaje)) {
        if (disponibles.has('productos_similares')) {
          return pedir('productos_similares', { productoId: intencion.productoId, limite: 5 });
        }
      }
      if (/categor/i.test(mensaje) && disponibles.has('listar_categorias')) {
        return pedir('listar_categorias', {});
      }
      if (disponibles.has('buscar_productos')) {
        return pedir('buscar_productos', {
          texto: intencion.texto,
          ...(intencion.precioMin !== undefined ? { precioMin: intencion.precioMin } : {}),
          ...(intencion.precioMax !== undefined ? { precioMax: intencion.precioMax } : {}),
          limite: 5,
        });
      }
      return final('Por ahora no puedo buscar en el catálogo. Intenta más tarde.', []);
    }

    // Categorías: responde con la lista (sin productos)
    const categorias = resultados
      .filter((r) => r.nombre === 'listar_categorias')
      .map((r) => parsear<{ categorias: { nombre: string }[] }>(r))
      .find(Boolean);
    if (categorias) {
      const nombres = categorias.categorias.map((c) => c.nombre);
      return final(
        nombres.length
          ? `Estas son las categorías del catálogo: ${nombres.join(', ')}.`
          : 'El catálogo aún no tiene categorías.',
        [],
      );
    }

    // Candidatos de la última búsqueda o de los similares
    const busquedas = resultados.filter(
      (r) => r.nombre === 'buscar_productos' || r.nombre === 'productos_similares',
    );
    const ultima = busquedas.at(-1);
    const candidatos =
      (ultima && parsear<{ productos: ProductoResultado[] }>(ultima)?.productos) ?? [];

    // Paso 2: reformulación si no hubo resultados
    const buscarLlamadas = llamadas.filter((l) => l.nombre === 'buscar_productos');
    if (s.permitirHerramientas && !candidatos.length && buscarLlamadas.length === 1) {
      const palabras = String(buscarLlamadas[0].argumentos.texto ?? '').split(' ');
      if (palabras.length > 1) {
        const larga = [...palabras].sort((a, b) => b.length - a.length || a.localeCompare(b))[0];
        return pedir('buscar_productos', { ...buscarLlamadas[0].argumentos, texto: larga });
      }
    }

    // Paso 3: precio y stock vigentes de los 2 primeros
    const confirmados = new Map<
      string,
      { precio: string; stockDisponible: number; estado: string }
    >();
    for (const r of resultados.filter((x) => x.nombre === 'obtener_producto')) {
      const v = parsear<{
        productoId: string;
        precio: string;
        stockDisponible: number;
        estado: string;
      }>(r);
      if (v) confirmados.set(v.productoId, v);
    }
    const yaConsultados = new Set(
      llamadas
        .filter((l) => l.nombre === 'obtener_producto')
        .map((l) => String(l.argumentos.productoId)),
    );
    const porConfirmar = candidatos.slice(0, 2).filter((p) => !yaConsultados.has(p.productoId));
    if (s.permitirHerramientas && porConfirmar.length && disponibles.has('obtener_producto')) {
      return pedirVarias(
        porConfirmar.map((p) => ({
          nombre: 'obtener_producto',
          argumentos: { productoId: p.productoId },
        })),
      );
    }

    // Paso 4: respuesta final
    const elegidos = candidatos
      .filter((p) => (confirmados.get(p.productoId)?.estado ?? p.estado) !== 'no_disponible')
      .slice(0, 3);
    if (!elegidos.length) {
      return final(
        `No encontré productos para «${intencion.texto}». Prueba con otras palabras o un rango de precio distinto.`,
        [],
      );
    }
    const porSimilitud = ultima?.nombre === 'productos_similares';
    const presupuesto =
      intencion.precioMax !== undefined
        ? ` dentro de tu presupuesto de S/ ${intencion.precioMax}`
        : '';
    const productos = elegidos.map((p) => {
      const v = confirmados.get(p.productoId);
      const precio = v ? v.precio : p.precio.toFixed(2);
      const stock = v ? `, ${v.stockDisponible} en stock` : '';
      return {
        productoId: p.productoId,
        motivo: `${porSimilitud ? 'Parecido al producto que indicaste' : `Coincide con «${intencion.texto}»`}${presupuesto}: S/ ${precio}${stock}.`,
      };
    });
    const nombres = elegidos.map((p) => p.titulo).join(', ');
    return final(
      porSimilitud
        ? `Estos productos se parecen al que indicaste: ${nombres}.`
        : `Encontré ${elegidos.length} opción(es) para «${intencion.texto}»: ${nombres}.`,
      productos,
    );
  }
}
