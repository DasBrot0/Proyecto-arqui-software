import type {
  DefinicionHerramienta,
  RespuestaModelo,
  SolicitudModelo,
} from '../src/dominio/modelo';
import type {
  CatalogoVigente,
  HerramientasCatalogo,
  LimitadorConsultas,
  ModeloLenguaje,
  SesionHerramientas,
} from '../src/dominio/puertos';

export const USUARIO = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const CHOMPA = '11111111-1111-4111-8111-111111111111';
export const CHALINA = '22222222-2222-4222-8222-222222222222';
export const PAUSADO = '33333333-3333-4333-8333-333333333333';
export const INVENTADO = '99999999-9999-4999-8999-999999999999';

const esquema = { type: 'object', properties: {} };
export const DEFINICIONES: DefinicionHerramienta[] = [
  'buscar_productos',
  'obtener_producto',
  'productos_similares',
  'listar_categorias',
].map((nombre) => ({ nombre, descripcion: nombre, esquema }));

const PRODUCTOS = [
  { productoId: CHOMPA, titulo: 'Chompa de alpaca', precio: 59.9, estado: 'disponible' },
  { productoId: CHALINA, titulo: 'Chalina de alpaca', precio: 30, estado: 'disponible' },
  { productoId: PAUSADO, titulo: 'Poncho de alpaca', precio: 120, estado: 'disponible' },
];

// Catálogo MCP falso: responde como catalogo-mcp (texto JSON por herramienta)
export class HerramientasFalsas implements HerramientasCatalogo {
  readonly llamadas: { nombre: string; argumentos: Record<string, unknown> }[] = [];
  readonly consultas: string[] = [];
  cerradas = 0;
  fallarAlAbrir = false;
  definiciones = DEFINICIONES;

  async abrir(consultaId: string): Promise<SesionHerramientas> {
    if (this.fallarAlAbrir) throw new Error('ECONNREFUSED catalogo-mcp');
    this.consultas.push(consultaId);
    return {
      listar: async () => this.definiciones,
      llamar: async (nombre, argumentos) => {
        this.llamadas.push({ nombre, argumentos });
        if (nombre === 'buscar_productos') {
          const texto = String(argumentos.texto ?? '');
          const max = argumentos.precioMax as number | undefined;
          const productos = PRODUCTOS.filter(
            (p) =>
              texto.split(' ').some((w) => p.titulo.toLowerCase().includes(w)) &&
              (max === undefined || p.precio <= max),
          );
          return {
            contenido: JSON.stringify({ total: productos.length, productos }),
            esError: false,
          };
        }
        if (nombre === 'obtener_producto') {
          const p = PRODUCTOS.find((x) => x.productoId === argumentos.productoId);
          if (!p) return { contenido: 'No existe', esError: true };
          return {
            contenido: JSON.stringify({
              productoId: p.productoId,
              precio: p.precio.toFixed(2),
              moneda: 'PEN',
              stockDisponible: 5,
              estado: p.estado,
            }),
            esError: false,
          };
        }
        if (nombre === 'productos_similares') {
          return {
            contenido: JSON.stringify({
              productos: PRODUCTOS.filter((p) => p.productoId !== argumentos.productoId),
            }),
            esError: false,
          };
        }
        return {
          contenido: JSON.stringify({ categorias: [{ categoriaId: 'tex', nombre: 'Textiles' }] }),
          esError: false,
        };
      },
      cerrar: async () => {
        this.cerradas++;
      },
    };
  }
}

// PAUSADO existe pero está no_disponible; INVENTADO no existe
export class CatalogoVigenteFalso implements CatalogoVigente {
  fallar = false;
  readonly pedidos: string[][] = [];
  async vigentes(ids: string[]) {
    this.pedidos.push(ids);
    if (this.fallar) throw new Error('svc-catalogo caído');
    return new Set(ids.filter((id) => id === CHOMPA || id === CHALINA));
  }
}

export class LimitadorFalso implements LimitadorConsultas {
  llamadas = 0;
  async permitir() {
    this.llamadas++;
    return true;
  }
}

// Modelo programable: devuelve las respuestas en orden (la última se repite)
export class ModeloGuionado implements ModeloLenguaje {
  readonly solicitudes: SolicitudModelo[] = [];
  constructor(private readonly respuestas: (Partial<RespuestaModelo> | Error)[]) {}
  async conversar(s: SolicitudModelo): Promise<RespuestaModelo> {
    this.solicitudes.push({ ...s, mensajes: [...s.mensajes] });
    const r = this.respuestas[Math.min(this.solicitudes.length - 1, this.respuestas.length - 1)];
    if (r instanceof Error) throw r;
    return { texto: '', llamadas: [], tokensEntrada: 10, tokensSalida: 5, ...r };
  }
}
