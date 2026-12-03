import type { ConfirmChannel } from 'amqplib';
import type { Pool } from 'pg';
import { log } from '../../../observabilidad/log';
import { declararExchange, EXCHANGE_EVENTOS } from './topologia';

// ESC-VEN-07 (ADR-TAC-VEN-07): publica DisputaResuelta en 5 s o menos (INTERVALO_OUTBOX_MS).
// Publicador del outbox: lee los eventos pendientes con FOR UPDATE SKIP LOCKED (funciona con
// varias tareas a la vez), los publica con confirmación del broker y los marca como publicados.
// Si RabbitMQ no está disponible, los eventos quedan en la tabla y se reintenta en el próximo ciclo.
export class PublicadorOutbox {
  private temporizador?: NodeJS.Timeout;

  constructor(
    private readonly pool: Pool,
    private readonly canal: ConfirmChannel,
    private readonly intervaloMs = 1000,
    private readonly lote = 100,
  ) {}

  async iniciar(): Promise<void> {
    await declararExchange(this.canal);
    const ciclo = async () => {
      try {
        await this.publicarPendientes();
      } catch (err) {
        log('error', 'Falló la publicación del outbox', { error: String(err) });
      }
      this.temporizador = setTimeout(ciclo, this.intervaloMs);
    };
    void ciclo();
  }

  detener(): void {
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  async publicarPendientes(): Promise<number> {
    const cliente = await this.pool.connect();
    try {
      await cliente.query('BEGIN');
      const { rows } = await cliente.query<{
        id: string;
        tipo: string;
        version: number;
        contenido: { eventId: string };
      }>(
        `SELECT id, tipo, version, contenido FROM outbox
          WHERE publicado_en IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [this.lote],
      );
      for (const fila of rows) {
        this.canal.publish(
          EXCHANGE_EVENTOS,
          `${fila.tipo}.v${fila.version}`,
          Buffer.from(JSON.stringify(fila.contenido)),
          {
            persistent: true,
            contentType: 'application/json',
            messageId: fila.contenido.eventId,
            type: fila.tipo,
          },
        );
      }
      if (rows.length > 0) {
        await this.canal.waitForConfirms();
        await cliente.query('UPDATE outbox SET publicado_en = now() WHERE id = ANY($1::bigint[])', [
          rows.map((f) => f.id),
        ]);
      }
      await cliente.query('COMMIT');
      return rows.length;
    } catch (err) {
      await cliente.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      cliente.release();
    }
  }
}
