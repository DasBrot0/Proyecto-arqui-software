// Cliente HTTP de la API de disputas de svc-vendedores. En AWS va por el API Gateway con el JWT del
// analista (grupo de Cognito); en desarrollo se envían X-Usuario-Id y X-Rol como lo haría el gateway.

const BASE = import.meta.env.VITE_API_URL ?? '';
export const ANALISTA_DEMO = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

export type Resolucion = 'a_favor_comprador' | 'a_favor_vendedor' | 'parcial';

export interface Disputa {
  id: string;
  subpedidoId: string;
  pedidoId: string;
  vendedorId: string;
  compradorId: string;
  motivo: string;
  estado: string;
  abiertaEn: string;
}

async function pedir<T>(ruta: string, opciones: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${ruta}`, {
    ...opciones,
    headers: {
      'content-type': 'application/json',
      'X-Usuario-Id': ANALISTA_DEMO,
      'X-Rol': 'analista',
      ...opciones.headers,
    },
  });
  if (!res.ok) {
    const cuerpo = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(cuerpo.error ?? `Error ${res.status}`);
  }
  return (await res.json()) as T;
}

export const apiDisputas = {
  abiertas: () => pedir<{ items: Disputa[] }>('/v1/disputas'),
  // Resolver publica DisputaResuelta (outbox); Pagos libera o reembolsa por su cuenta (Choreography)
  resolver: (id: string, resolucion: Resolucion, montoReembolso?: string) =>
    pedir<Disputa>(`/v1/disputas/${id}/resolucion`, {
      method: 'POST',
      body: JSON.stringify({ resolucion, ...(montoReembolso ? { montoReembolso } : {}) }),
    }),
};
