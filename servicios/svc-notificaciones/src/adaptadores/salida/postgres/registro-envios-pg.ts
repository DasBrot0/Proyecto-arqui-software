import type { Pool } from 'pg';
import type { Canal, Envio } from '../../../dominio/notificacion';
import type { RegistroEnvios } from '../../../dominio/puertos';

// Registro de envíos en `notificaciones.envio`. El estado se guarda antes de confirmar el mensaje
// a RabbitMQ, de modo que un reintento solo reenvía los canales que no quedaron ENVIADOS.
export class RegistroEnviosPg implements RegistroEnvios {
  constructor(private readonly pool: Pool) {}

  async yaEnviado(eventId: string, canal: Canal): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `SELECT 1 FROM notificaciones.envio
        WHERE event_id = $1 AND canal = $2 AND estado IN ('ENVIADO', 'DESCARTADO')`,
      [eventId, canal],
    );
    return (rowCount ?? 0) > 0;
  }

  async registrar(e: Envio): Promise<void> {
    await this.pool.query(
      `INSERT INTO notificaciones.envio
         (event_id, tipo, canal, destinatario, estado, proveedor_mensaje_id, error, pedido_id, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (event_id, canal) DO UPDATE SET
         estado = EXCLUDED.estado,
         proveedor_mensaje_id = EXCLUDED.proveedor_mensaje_id,
         error = EXCLUDED.error,
         intentos = notificaciones.envio.intentos + 1,
         actualizado_en = now()
       WHERE notificaciones.envio.estado = 'FALLIDO'`,
      [
        e.eventId,
        e.tipo,
        e.canal,
        e.destinatario,
        e.estado,
        e.proveedorMensajeId ?? null,
        e.error ?? null,
        e.pedidoId ?? null,
        e.correlationId ?? null,
      ],
    );
  }
}
