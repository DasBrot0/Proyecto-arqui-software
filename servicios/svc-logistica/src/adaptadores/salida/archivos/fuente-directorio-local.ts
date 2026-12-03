import { mkdir, readdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { ArchivoCourier, FuenteArchivos } from '../../../dominio/puertos';

// Adaptador de desarrollo del puerto FuenteArchivos: lee <directorio>/<courierId>/*.csv y, al
// terminar, los mueve a <directorio>/<courierId>/procesados/. En producción se usa un adaptador
// SFTP que además guarda una copia del archivo en S3 (ADR-LOG-04).
export class FuenteDirectorioLocal implements FuenteArchivos {
  constructor(private readonly directorio: string) {}

  async descargar(courierId: string): Promise<ArchivoCourier[]> {
    const carpeta = path.join(this.directorio, path.basename(courierId));
    let nombres: string[];
    try {
      nombres = await readdir(carpeta);
    } catch {
      return []; // sin carpeta: el courier no envió archivo hoy
    }
    const archivos: ArchivoCourier[] = [];
    for (const nombre of nombres.filter((n) => n.endsWith('.csv')).sort()) {
      archivos.push({
        courierId,
        nombre,
        contenido: await readFile(path.join(carpeta, nombre), 'utf8'),
      });
    }
    return archivos;
  }

  async marcarProcesado(archivo: ArchivoCourier): Promise<void> {
    const carpeta = path.join(this.directorio, path.basename(archivo.courierId));
    await mkdir(path.join(carpeta, 'procesados'), { recursive: true });
    await rename(
      path.join(carpeta, archivo.nombre),
      path.join(carpeta, 'procesados', archivo.nombre),
    );
  }
}
