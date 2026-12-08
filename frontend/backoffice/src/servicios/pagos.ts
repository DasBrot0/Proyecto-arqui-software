const BASE = import.meta.env.VITE_API_URL ?? '';
const OPERACIONES_DEMO = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

export interface CobroOperaciones {
  cobroId: string;
  pedidoId: string;
  estado: 'pendiente' | 'confirmado' | 'rechazado' | 'cancelado';
  estadoPantalla: string;
  monto: string;
  referenciaPasarela: string | null;
  cargosEnviados: number;
  consultasEstado: number;
  sinRespuestaEn: string | null;
  revisionManualDesde: string | null;
  motivoRechazo: string | null;
  creadoEn: string;
  confirmadoEn: string | null;
}

export type MotivoRechazo = 'firma_invalida' | 'fuera_de_ventana';

export interface WebhookRechazado {
  motivo: MotivoRechazo;
  origen: string | null;
  referenciaDeclarada: string | null;
  recibidoEn: string;
}

export interface PanelWebhooks {
  totales: Record<MotivoRechazo, number> & { total: number };
  items: WebhookRechazado[];
}

async function pedir<T>(ruta: string): Promise<T> {
  const res = await fetch(`${BASE}${ruta}`, {
    headers: { 'X-Usuario-Id': OPERACIONES_DEMO, 'X-Rol': 'operaciones' },
    cache: 'no-store',
  });
  if (!res.ok) {
    const cuerpo = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(cuerpo.error ?? `svc-pagos no respondió (${res.status})`);
  }
  return (await res.json()) as T;
}

export type TipoAtaque = 'sin_firma' | 'firma_inventada' | 'reenvio_viejo';

export const ATAQUES: Record<TipoAtaque, { titulo: string; detalle: string }> = {
  sin_firma: {
    titulo: 'Webhook sin firma',
    detalle: 'Mensaje «pago aprobado» sin la cabecera x-signature.',
  },
  firma_inventada: {
    titulo: 'Firma inventada',
    detalle: 'x-signature con la hora actual y un HMAC al azar (sin conocer el secreto).',
  },
  reenvio_viejo: {
    titulo: 'Reenvío de hace 10 min',
    detalle: 'Marca de tiempo de hace 600 s: fuera de la ventana de 5 min (anti-reenvío).',
  },
};

function hexAlAzar(bytes: number): string {
  const datos = crypto.getRandomValues(new Uint8Array(bytes));
  return [...datos].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface ResultadoAtaque {
  status: number;
  cuerpo: { error?: string; motivo?: string; estado?: string };
}

export async function enviarWebhookFalso(
  tipo: TipoAtaque,
  referencia: string,
): Promise<ResultadoAtaque> {
  const ahoraS = Math.floor(Date.now() / 1000);
  const cabeceras: Record<string, string> = {
    'content-type': 'application/json',
    'x-request-id': crypto.randomUUID(),
  };
  if (tipo === 'firma_inventada') cabeceras['x-signature'] = `ts=${ahoraS},v1=${hexAlAzar(32)}`;
  if (tipo === 'reenvio_viejo') cabeceras['x-signature'] = `ts=${ahoraS - 600},v1=${hexAlAzar(32)}`;
  const res = await fetch(`${BASE}/v1/webhooks/pasarela`, {
    method: 'POST',
    headers: cabeceras,
    body: JSON.stringify({ referencia, estado: 'approved' }),
  });
  return { status: res.status, cuerpo: await res.json().catch(() => ({})) };
}

export const apiPagos = {
  cobros: (limite = 20) =>
    pedir<{ items: CobroOperaciones[] }>(`/v1/operaciones/cobros?limite=${limite}`),
  webhooksRechazados: (limite = 30) =>
    pedir<PanelWebhooks>(`/v1/operaciones/webhooks-rechazados?limite=${limite}`),
};

export const referenciaDe = (c: CobroOperaciones) => c.referenciaPasarela ?? `sim-${c.pedidoId}`;
