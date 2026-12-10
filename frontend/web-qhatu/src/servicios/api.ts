// Capa de servicios (modelo): clientes HTTP de las APIs /v1. En AWS todas pasan por el API Gateway
// con el JWT de Cognito; en desarrollo Vite las redirige a cada servicio (vite.config.ts) y el
// usuario se envía en X-Usuario-Id, como lo haría el API Gateway tras validar el token.

const BASE = import.meta.env.VITE_API_URL ?? '';
const COMPRADOR_DEMO = '99999999-9999-4999-8999-999999999999';
// Vendedor de los datos de demostración de svc-catalogo (panel «Subpedidos nuevos»)
const VENDEDOR_DEMO = '44444444-4444-4444-8444-444444444444';

export function usuarioActual(): string {
  try {
    return localStorage.getItem('qhatu.usuario') ?? COMPRADOR_DEMO;
  } catch {
    return COMPRADOR_DEMO;
  }
}

export function vendedorActual(): string {
  try {
    return localStorage.getItem('qhatu.vendedor') ?? VENDEDOR_DEMO;
  } catch {
    return VENDEDOR_DEMO;
  }
}

// URL de la conexión en vivo (ADR-TRE-01). En AWS: wss://… de la API Gateway WebSocket API con
// ?token=<JWT de Cognito> (se valida en $connect). En local: el servidor ws de svc-tiempo-real
// (puerto 3010) con ?usuarioId=, como el X-Usuario-Id del resto de las llamadas.
export function urlTiempoReal(usuarioId: string): string {
  const base = import.meta.env.VITE_WS_URL ?? 'ws://localhost:3010';
  let token: string | null = null;
  try {
    token = localStorage.getItem('qhatu.token');
  } catch {
    token = null;
  }
  const consulta: Record<string, string> = token ? { token } : { usuarioId };
  return `${base}?${new URLSearchParams(consulta)}`;
}

export class ErrorApi extends Error {
  constructor(
    readonly estado: number,
    mensaje: string,
    // Segundos de la cabecera Retry-After (p. ej. búsqueda en modo degradado, ESC-CAT-01)
    readonly reintentarEn?: number,
  ) {
    super(mensaje);
  }

  // 502/503/504: el servicio no respondió (caído, sin levantar o en modo degradado)
  get noDisponible(): boolean {
    return this.estado === 502 || this.estado === 503 || this.estado === 504;
  }
}

// Qué parte de Qhatu atiende cada ruta, para el mensaje cuando su servicio no responde. Va de la
// más específica a la más general (/v1/vendedor/ antes que /v1/vendedores).
const SERVICIOS: [prefijo: string, mensaje: string][] = [
  ['/v1/busqueda', 'La búsqueda no está disponible en este momento'],
  ['/v1/sugerencias', 'La búsqueda no está disponible en este momento'],
  ['/v1/productos', 'El catálogo no está disponible en este momento'],
  ['/v1/categorias', 'Las categorías no están disponibles en este momento'],
  ['/v1/carrito', 'El carrito no está disponible en este momento'],
  ['/v1/pedidos', 'Los pedidos no están disponibles en este momento'],
  ['/v1/vendedor/subpedidos', 'Tus subpedidos no están disponibles en este momento'],
  ['/v1/vendedores', 'La información del vendedor no está disponible en este momento'],
  ['/v1/asistente', 'El asistente no está disponible en este momento'],
  ['/v1/pagos', 'No pudimos consultar el estado de tu pago en este momento'],
];

function mensajeNoDisponible(ruta: string): string {
  const fila = SERVICIOS.find(([prefijo]) => ruta.startsWith(prefijo));
  return `${fila?.[1] ?? 'Este servicio no está disponible en este momento'}. Vuelve a intentarlo en unos minutos.`;
}

async function pedir<T>(ruta: string, opciones: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${ruta}`, {
      ...opciones,
      headers: {
        'content-type': 'application/json',
        'X-Usuario-Id': usuarioActual(),
        ...opciones.headers,
      },
    });
  } catch {
    // Sin respuesta (gateway caído o sin red): se trata como servicio no disponible
    throw new ErrorApi(
      503,
      'No se pudo conectar con Qhatu. Revisa tu conexión y vuelve a intentarlo.',
    );
  }
  if (!res.ok) {
    // Si el servicio no está levantado, el gateway responde con HTML (sin campo error)
    const cuerpo = (await res.json().catch(() => ({}))) as { error?: string };
    const reintentarEn = Number(res.headers.get('Retry-After')) || undefined;
    const noDisponible = res.status === 502 || res.status === 503 || res.status === 504;
    const mensaje =
      cuerpo.error ??
      (noDisponible
        ? mensajeNoDisponible(ruta)
        : res.status >= 500
          ? 'Ocurrió un error inesperado. Vuelve a intentarlo en unos minutos.'
          : `No se pudo completar la solicitud (${res.status})`);
    throw new ErrorApi(res.status, mensaje, reintentarEn);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export interface ProductoResumen {
  productoId: string;
  titulo: string;
  precio: number | string;
  estado: string;
  vendedorId?: string;
  categoriaId?: string | null;
}

// Tamaño de página de GET /v1/busqueda (TAMANO_PAGINA de svc-busqueda)
export const RESULTADOS_POR_PAGINA = 24;

// Nivel de la degradación en cascada que respondió (ESC-CAT-01; docs/busqueda/README.md)
export type ModoBusqueda = 'completo' | 'cache' | 'basico';

export interface ResultadoBusqueda {
  total: number;
  pagina: number;
  items: ProductoResumen[];
  modo?: ModoBusqueda;
  copiaDe?: string; // modo cache: cuándo se guardó la copia
  reintentarEn?: number; // modos degradados: segundos hasta volver a probar la búsqueda completa
  sugerenciaCorreccion?: string; // «¿Quisiste decir…?»
}

export interface Ficha {
  productoId: string;
  vendedorId: string;
  categoriaId: string | null;
  titulo: string;
  descripcion: string;
  precio: string;
  estado: 'disponible' | 'agotado' | 'no_disponible';
  unidadesVendidas: number;
}

export interface NodoCategoria {
  id: string;
  nombre: string;
  hijas: NodoCategoria[];
}

export interface ItemCarrito {
  productoId: string;
  cantidad: number;
  titulo?: string;
  precio?: string;
}

export interface Carrito {
  grupos: { vendedorId: string; subtotal: string; items: ItemCarrito[] }[];
  items: ItemCarrito[];
}

// Asistente de compra (contratos/apis/asistente.v1.yaml)
export interface RespuestaAsistente {
  respuesta: string;
  productos: { productoId: string; motivo: string }[];
  herramientasUsadas: string[];
}

export interface Pedido {
  pedidoId: string;
  estado: string;
  subtotal: string;
  envio: string;
  total: string;
  creadoEn: string;
  subpedidos: {
    subpedidoId: string;
    vendedorId: string;
    estado: string;
    tarifaRespaldo: boolean;
    envio: string;
  }[];
}

export interface Subpedido {
  subpedidoId: string;
  pedidoId: string;
  estado: string;
  items: { productoId: string; cantidad: number }[];
}

// Perfil público del vendedor (svc-vendedores: vistaPublica + reputación, sin el documento)
export interface PerfilVendedor {
  id: string;
  nombre: string;
  categoria: string;
  estado: 'PENDIENTE' | 'VERIFICADO' | 'OBSERVADO' | 'RECHAZADO' | 'SUSPENDIDO';
  reputacion: { promedio: number; cantidad: number };
}

// Reseña tal como la devuelve GET /v1/vendedores/{id}/resenas (las 50 más recientes)
export interface Resena {
  id: string;
  subpedidoId: string;
  vendedorId: string;
  compradorId: string;
  calificacion: number;
  comentario: string;
  creadaEn: string;
}

// Varias tarjetas del mismo vendedor comparten una sola solicitud. Dura 30 s, como el Cache-Aside
// del perfil en el servidor (ADR-TAC-VEN-03); una falla no se guarda.
const perfiles = new Map<string, { promesa: Promise<PerfilVendedor>; vence: number }>();
function perfilVendedor(id: string): Promise<PerfilVendedor> {
  const guardado = perfiles.get(id);
  if (guardado && guardado.vence > Date.now()) return guardado.promesa;
  const promesa = pedir<PerfilVendedor>(`/v1/vendedores/${encodeURIComponent(id)}`);
  perfiles.set(id, { promesa, vence: Date.now() + 30_000 });
  promesa.catch(() => perfiles.delete(id));
  return promesa;
}

export type EstadoPago =
  'procesando' | 'en_verificacion' | 'revision_manual' | 'confirmado' | 'rechazado' | 'cancelado';

export interface PagoDelPedido {
  pedidoId: string;
  cobroId: string;
  estado: EstadoPago;
  monto: string;
  motivoRechazo: string | null;
  actualizadoEn: string;
}

// Aviso en vivo: tipo = nombre del evento de dominio
export interface MensajeTiempoReal {
  tipo: string;
  datos: Record<string, unknown>;
  ocurridoEn: string;
}

export const api = {
  // `categoria` filtra por categoriaId exacto (contratos/apis/busqueda.v1.yaml)
  // Páginas de 24 resultados; `pagina` empieza en 1
  buscar: (q: string, orden = 'relevancia', categoria?: string, pagina = 1) =>
    pedir<ResultadoBusqueda>(
      `/v1/busqueda?${new URLSearchParams({
        q,
        orden,
        ...(categoria && { categoria }),
        ...(pagina > 1 && { pagina: String(pagina) }),
      })}`,
    ),
  sugerir: (q: string) =>
    pedir<{ sugerencias: string[] }>(`/v1/sugerencias?${new URLSearchParams({ q })}`),
  // Navegación por categorías (svc-catalogo, sin OpenSearch): la usa el modo degradado (ESC-CAT-01)
  categorias: () => pedir<{ categorias: NodoCategoria[] }>('/v1/categorias'),
  productosDeCategoria: (id: string) =>
    pedir<{ items: ProductoResumen[] }>(`/v1/categorias/${encodeURIComponent(id)}/productos`),
  ficha: (id: string) => pedir<Ficha>(`/v1/productos/${encodeURIComponent(id)}`),
  // Productos similares de la ficha (ADR-CAT-10)
  similares: (id: string, limite = 6) =>
    pedir<{ items: ProductoResumen[] }>(
      `/v1/busqueda/productos/${encodeURIComponent(id)}/similares?limite=${limite}`,
    ),
  perfilVendedor,
  resenasVendedor: (id: string) =>
    pedir<{ items: Resena[] }>(`/v1/vendedores/${encodeURIComponent(id)}/resenas`),
  estadoAsistente: () => pedir<{ habilitado: boolean }>('/v1/asistente/estado'),
  consultarAsistente: (mensaje: string) =>
    pedir<RespuestaAsistente>('/v1/asistente/consultas', {
      method: 'POST',
      body: JSON.stringify({ mensaje }),
    }),
  // Subpedidos del vendedor (RF-PED-09): el estado siempre se lee por REST
  subpedidosVendedor: (vendedorId = vendedorActual()) =>
    pedir<{ items: Subpedido[] }>('/v1/vendedor/subpedidos', {
      headers: { 'X-Usuario-Id': vendedorId },
    }),
  carrito: () => pedir<Carrito>('/v1/carrito'),
  ponerEnCarrito: (productoId: string, cantidad: number) =>
    pedir<void>(`/v1/carrito/items/${productoId}`, {
      method: 'PUT',
      body: JSON.stringify({ cantidad }),
    }),
  deshacerCarrito: (productoId: string) =>
    pedir<void>('/v1/carrito/deshacer', { method: 'POST', body: JSON.stringify({ productoId }) }),
  pedidos: () => pedir<{ items: Pedido[] }>('/v1/pedidos'),
  detallePedido: (id: string) => pedir<Pedido>('/v1/pedidos/' + encodeURIComponent(id)),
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
  estadoPago: (pedidoId: string) =>
    pedir<PagoDelPedido>(`/v1/pagos/pedidos/${encodeURIComponent(pedidoId)}/estado`),
};
