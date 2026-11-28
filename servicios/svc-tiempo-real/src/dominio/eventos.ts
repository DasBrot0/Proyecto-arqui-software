import { randomUUID } from 'node:crypto';

// Sobre común de los eventos de dominio (contratos/eventos). Se publican en el exchange
// topic `qhatu.eventos` con routing key `<tipo>.v<version>`.
export interface EventoDominio<T = Record<string, unknown>> {
  eventId: string;
  tipo: string;
  version: number;
  ocurridoEn: string;
  productor: string;
  correlationId: string;
  datos: T;
}

export function crearEvento<T>(
  tipo: string,
  productor: string,
  datos: T,
  correlationId: string,
  ahora: Date = new Date(),
): EventoDominio<T> {
  return {
    eventId: randomUUID(),
    tipo,
    version: 1,
    ocurridoEn: ahora.toISOString(),
    productor,
    correlationId,
    datos,
  };
}
