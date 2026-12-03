// Punto de entrada: logistica-importador, tarea ECS programada a diario con EventBridge Scheduler
// (ADR-LOG-04). Ejecuta la tubería descargar -> parsear -> normalizar -> persistir/publicar y termina.
// Los EntregaConfirmada quedan en el outbox; los publica svc-logistica.
import { FuenteDirectorioLocal } from './adaptadores/salida/archivos/fuente-directorio-local';
import { componer } from './composicion';
import { config } from './config';
import { importarEstados } from './dominio/importacion';
import { log } from './observabilidad/log';

async function main() {
  const { pool, uow, envios } = await componer();
  try {
    const reporte = await importarEstados(
      uow,
      new FuenteDirectorioLocal(config.importadorDirectorio),
      envios,
    );
    log(reporte.rechazadas.length > 0 ? 'warn' : 'info', 'Importación de estados terminada', {
      ...reporte,
    });
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  log('error', 'Falló logistica-importador', { error: String(err) });
  process.exit(1);
});
