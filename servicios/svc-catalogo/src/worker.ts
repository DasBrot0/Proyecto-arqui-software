import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { componer } from './composicion';
import { leerConfig } from './config';
import { ProcesadorCargas } from './dominio/casos-uso/carga-masiva';
import { log } from './observabilidad/log';

// svc-catalogo-worker: misma imagen que svc-catalogo, otro comando. Toma las cargas pendientes
// (FOR UPDATE SKIP LOCKED) y las pasa por la tubería pipe-and-filter de carga masiva. Los eventos
// ProductoActualizado quedan en el outbox y los publica svc-catalogo.
// Latido para la verificación de salud del contenedor (el worker no expone HTTP): la tarea lo da
// por sano si el archivo se actualizó hace menos de 2 min. Va en /tmp (volumen efímero; el resto
// del sistema de archivos es de solo lectura).
export const ARCHIVO_LATIDO = path.join(tmpdir(), 'qhatu-worker-latido');
function latir() {
  try {
    writeFileSync(ARCHIVO_LATIDO, new Date().toISOString());
  } catch {
    // sin /tmp escribible el worker sigue; solo falla su verificación de salud
  }
}

async function principal() {
  const config = leerConfig();
  const deps = await componer(config);
  const procesador = new ProcesadorCargas(deps.uow, deps.archivos, deps.sanitizador);
  log('info', 'svc-catalogo-worker iniciado');

  const ciclo = async () => {
    latir();
    try {
      let carga = await procesador.procesarSiguiente();
      while (carga) {
        log('info', 'Carga procesada', {
          cargaId: carga.id,
          estado: carga.estado,
          validas: carga.filasValidas,
          rechazadas: carga.filasRechazadas,
        });
        carga = await procesador.procesarSiguiente();
      }
    } catch (err) {
      log('error', 'Falló el procesamiento de una carga', { error: String(err) });
    }
    setTimeout(ciclo, config.intervaloWorkerMs);
  };
  void ciclo();
}

principal().catch((err) => {
  log('error', 'No se pudo iniciar svc-catalogo-worker', { error: String(err) });
  process.exit(1);
});
