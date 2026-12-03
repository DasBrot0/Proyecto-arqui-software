import type { EventoDominio } from './eventos';

export type Canal = 'whatsapp' | 'correo';

export interface Mensaje {
  canal: Canal;
  destinatario: string;
  plantilla: string;
  datos: Record<string, string>;
  idempotencyKey: string; // `<eventId>:<canal>`: el ambassador no reenvía un mensaje repetido
}

export interface Destinatario {
  correo?: string;
  telefono?: string;
}

export type EstadoEnvio = 'ENVIADO' | 'FALLIDO' | 'DESCARTADO';

export interface Envio {
  eventId: string;
  tipo: string;
  canal: Canal;
  destinatario: string;
  estado: EstadoEnvio;
  proveedorMensajeId?: string;
  error?: string;
}

// El proveedor rechazó el mensaje de forma definitiva (p. ej. número inválido): no se reintenta.
export class EnvioRechazadoError extends Error {}

interface DefinicionPlantilla {
  plantilla: string;
  pedidoId: (datos: Record<string, unknown>) => string | undefined;
  datos: (datos: Record<string, unknown>) => Record<string, string>;
}

const texto = (v: unknown) => (v === undefined || v === null ? '' : String(v));

// Plantillas por evento de dominio (RF-PED-11). Un evento nuevo = una entrada nueva.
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
export function armarMensajes(evento: EventoDominio, destinatario: Destinatario): Mensaje[] {
  const def = PLANTILLAS[evento.tipo];
  if (!def) return [];
  const datos = def.datos(evento.datos as Record<string, unknown>);
  const mensajes: Mensaje[] = [];
  if (destinatario.telefono) {
    mensajes.push({
      canal: 'whatsapp',
      destinatario: destinatario.telefono,
      plantilla: def.plantilla,
      datos,
      idempotencyKey: `${evento.eventId}:whatsapp`,
    });
  }
  if (destinatario.correo) {
    mensajes.push({
      canal: 'correo',
      destinatario: destinatario.correo,
      plantilla: def.plantilla,
      datos,
      idempotencyKey: `${evento.eventId}:correo`,
    });
  }
  return mensajes;
}

export function pedidoDelEvento(evento: EventoDominio): string | undefined {
  return PLANTILLAS[evento.tipo]?.pedidoId(evento.datos as Record<string, unknown>);
}
