import type { EventoDominio } from './eventos';

export type Canal = string;

export interface Mensaje {
  canal: Canal;
  destinatario: string;
  plantilla: string;
  datos: Record<string, string>;
  idempotencyKey: string; // `<eventId>:<canal>`: el ambassador no reenvÃ­a un mensaje repetido
}

export interface Destinatario {
  compradorId?: string;
  correo?: string;
  telefono?: string;
}

export type EstadoEnvio = 'ENVIADO' | 'FALLIDO' | 'DESCARTADO';

export interface Envio {
  eventId: string;
  pedidoId?: string;
  correlationId?: string;
  tipo: string;
  canal: Canal;
  destinatario: string;
  estado: EstadoEnvio;
  proveedorMensajeId?: string;
  error?: string;
}

// El proveedor rechazÃ³ el mensaje de forma definitiva (p. ej. nÃºmero invÃ¡lido): no se reintenta.
export class EnvioRechazadoError extends Error {}

interface DefinicionPlantilla {
  plantilla: string;
  pedidoId: (datos: Record<string, unknown>) => string | undefined;
  datos: (datos: Record<string, unknown>) => Record<string, string>;
}

const texto = (v: unknown) => (v === undefined || v === null ? '' : String(v));

export const PLANTILLAS: Record<string, DefinicionPlantilla> = {
  PagoConfirmado: {
    plantilla: 'pago_confirmado',
    pedidoId: (d) => texto(d.pedidoId),
    datos: (d) => ({ pedidoId: texto(d.pedidoId), monto: texto(d.monto) }),
  },
  PagoRechazado: {
    plantilla: 'pago_rechazado',
    pedidoId: (d) => texto(d.pedidoId),
    datos: (d) => ({ pedidoId: texto(d.pedidoId), motivo: texto(d.motivo) }),
  },
  EntregaConfirmada: {
    plantilla: 'entrega_confirmada',
    pedidoId: (d) => texto(d.pedidoId),
    datos: (d) => ({ pedidoId: texto(d.pedidoId), subpedidoId: texto(d.subpedidoId) }),
  },
  DisputaAbierta: {
    plantilla: 'disputa_abierta',
    pedidoId: (d) => (d.pedidoId ? texto(d.pedidoId) : undefined),
    datos: (d) => ({ disputaId: texto(d.disputaId), subpedidoId: texto(d.subpedidoId) }),
  },
  // Resultado de la disputa (Choreography, 8.2). El contacto se busca por pedido (campo opcional
  // pedidoId del contrato); el vendedor recibe el aviso en vivo por svc-tiempo-real.
  DisputaResuelta: {
    plantilla: 'disputa_resuelta',
    pedidoId: (d) => (d.pedidoId ? texto(d.pedidoId) : undefined),
    datos: (d) => ({
      disputaId: texto(d.disputaId),
      subpedidoId: texto(d.subpedidoId),
      resolucion: texto(d.resolucion),
      montoReembolso: texto(d.montoReembolso),
    }),
  },
  ReembolsoEmitido: {
    plantilla: 'reembolso_emitido',
    pedidoId: (d) => texto(d.pedidoId),
    datos: (d) => ({ pedidoId: texto(d.pedidoId), monto: texto(d.monto), motivo: texto(d.motivo) }),
  },
};

export const EVENTOS_NOTIFICADOS = Object.keys(PLANTILLAS);

// Arma un mensaje por cada canal con datos de contacto disponibles.
export interface CanalActivo {
  codigo: string;
  campoDestino: 'correo' | 'telefono' | 'compradorId';
}
export const CANALES_PREDETERMINADOS: CanalActivo[] = [
  { codigo: 'whatsapp', campoDestino: 'telefono' },
  { codigo: 'correo', campoDestino: 'correo' },
];

export function armarMensajes(
  evento: EventoDominio,
  destinatario: Destinatario,
  canales = CANALES_PREDETERMINADOS,
): Mensaje[] {
  const def = PLANTILLAS[evento.tipo];
  if (!def) return [];
  const datos = def.datos(evento.datos as Record<string, unknown>);
  const mensajes: Mensaje[] = [];
  for (const canal of canales) {
    const destino = destinatario[canal.campoDestino];
    if (destino)
      mensajes.push({
        canal: canal.codigo,
        destinatario: destino,
        plantilla: def.plantilla,
        datos,
        idempotencyKey: evento.eventId + ':' + canal.codigo,
      });
  }
  return mensajes;
}

export function pedidoDelEvento(evento: EventoDominio): string | undefined {
  return PLANTILLAS[evento.tipo]?.pedidoId(evento.datos as Record<string, unknown>);
}
