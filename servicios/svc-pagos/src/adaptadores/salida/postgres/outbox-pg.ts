import type { PoolClient } from 'pg';
import type { EventoDominio, Outbox, RegistroEventosProcesados } from '../../../dominio/eventos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';

// Escribe el evento en la tabla outbox con el mismo cliente (transacción) que el cambio de negocio.
// Se valida contra el contrato antes de guardarlo: un evento que no cumple no sale del servicio.
export class OutboxPg implements Outbox {
  constructor(
    private readonly cliente: PoolClient,
    private readonly validador?: ValidadorEventos,
  ) {}

  async agregar(evento: EventoDominio): Promise<void> {
    this.validador?.validar(evento);
    await this.cliente.query(
      'INSERT INTO outbox (event_id, tipo, version, contenido) VALUES ($1, $2, $3, $4)',
      [evento.eventId, evento.tipo, evento.version, JSON.stringify(evento)],
    );
  }
}

// Tabla evento_procesado (ADR-TAC-PAG-10) (clave única por eventId) escrita en la misma transacción del cambio.
export class RegistroEventosProcesadosPg implements RegistroEventosProcesados {
  constructor(private readonly cliente: PoolClient) {}

  async registrar(eventId: string, tipo: string): Promise<boolean> {
    const { rowCount } = await this.cliente.query(
      'INSERT INTO evento_procesado (event_id, tipo) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [eventId, tipo],
    );
    return rowCount === 1;
  }
}
