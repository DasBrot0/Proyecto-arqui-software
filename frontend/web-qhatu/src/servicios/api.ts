// Capa de servicios (modelo): clientes HTTP de las APIs /v1. En AWS todas pasan por el API Gateway
// con el JWT de Cognito; en desarrollo Vite las redirige a cada servicio (vite.config.ts) y el
// usuario se envía en X-Usuario-Id, como lo haría el API Gateway tras validar el token.

const BASE = import.meta.env.VITE_API_URL ?? '';
const COMPRADOR_DEMO = '99999999-9999-4999-8999-999999999999';

export function usuarioActual(): string {
  try {
    return localStorage.getItem('qhatu.usuario') ?? COMPRADOR_DEMO;
  } catch {
    return COMPRADOR_DEMO;
  }
}

export class ErrorApi extends Error {
  constructor(
    readonly estado: number,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

async function pedir<T>(ruta: string, opciones: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${ruta}`, {
    ...opciones,
    headers: {
      'content-type': 'application/json',
      'X-Usuario-Id': usuarioActual(),
      ...opciones.headers,
    },
  });
  if (!res.ok) {
    const cuerpo = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ErrorApi(res.status, cuerpo.error ?? `Error ${res.status}`);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export interface ProductoResumen {
  productoId: string;
  titulo: string;
  precio: number | string;
  estado: string;
}

export interface ResultadoBusqueda {
  total: number;
  pagina: number;
  items: ProductoResumen[];
}

export interface Ficha {
  productoId: string;
  vendedorId: string;
  titulo: string;
  descripcion: string;
  precio: string;
  estado: 'disponible' | 'agotado' | 'no_disponible';
}

export interface ItemCarrito {
  productoId: string;
  cantidad: number;
  titulo?: string;
  precio?: string;
}

export interface Carrito {
  grupos: { vendedorId: string; items: ItemCarrito[] }[];
  items: ItemCarrito[];
}

export const api = {
  buscar: (q: string, orden = 'relevancia') =>
    pedir<ResultadoBusqueda>(`/v1/busqueda?${new URLSearchParams({ q, orden })}`),
  sugerir: (q: string) =>
    pedir<{ sugerencias: string[] }>(`/v1/sugerencias?${new URLSearchParams({ q })}`),
  ficha: (id: string) => pedir<Ficha>(`/v1/productos/${encodeURIComponent(id)}`),
  carrito: () => pedir<Carrito>('/v1/carrito'),
  ponerEnCarrito: (productoId: string, cantidad: number) =>
    pedir<void>(`/v1/carrito/items/${productoId}`, {
      method: 'PUT',
      body: JSON.stringify({ cantidad }),
    }),
  quitarDelCarrito: (productoId: string) =>
    pedir<void>(`/v1/carrito/items/${productoId}`, { method: 'DELETE' }),
  // La clave de idempotencia evita un pedido doble por doble clic o reintento (ESC-PED-07)
  checkout: (
    datos: {
      direccionEntrega: { distrito: string; direccion: string };
      contacto: { correo?: string; telefono?: string };
    },
    claveIdempotencia: string,
  ) =>
    pedir<{ pedido: { pedidoId: string; estado: string }; cobro?: { urlPago?: string } }>(
      '/v1/pedidos',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': claveIdempotencia },
        body: JSON.stringify(datos),
      },
    ),
};
