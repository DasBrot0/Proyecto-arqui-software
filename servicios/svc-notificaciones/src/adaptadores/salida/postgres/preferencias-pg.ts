import type { Pool } from 'pg';
import type { CanalActivo } from '../../../dominio/notificacion';
import type { PreferenciasNotificacion } from '../../../dominio/puertos';

export class PreferenciasPg implements PreferenciasNotificacion {
  constructor(private readonly pool: Pool) {}
  async activas(usuarioId?: string): Promise<CanalActivo[]> {
    const { rows } = await this.pool.query(
      'SELECT c.codigo, c.campo_destino AS "campoDestino" FROM notificaciones.canal c LEFT JOIN notificaciones.preferencia_canal p ON p.canal=c.codigo AND p.usuario_id=$1 WHERE c.activo AND COALESCE(p.activo,true) ORDER BY c.codigo',
      [usuarioId ?? null],
    );
    return rows;
  }
}
