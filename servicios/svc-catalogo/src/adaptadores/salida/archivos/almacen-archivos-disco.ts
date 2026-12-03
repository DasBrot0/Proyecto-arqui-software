import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AlmacenArchivos } from '../../../dominio/puertos';

// Archivos de carga masiva en disco para desarrollo. En AWS el mismo puerto se implementa con el
// bucket `qhatu-catalogo-cargas` de S3 (los archivos se borran a los 7 días).
export class AlmacenArchivosDisco implements AlmacenArchivos {
  constructor(private readonly raiz: string) {}

  private ruta(clave: string): string {
    const ruta = path.resolve(this.raiz, clave);
    if (!ruta.startsWith(path.resolve(this.raiz))) throw new Error('Clave de archivo inválida');
    return ruta;
  }

  async guardar(clave: string, contenido: string): Promise<void> {
    const ruta = this.ruta(clave);
    await mkdir(path.dirname(ruta), { recursive: true });
    await writeFile(ruta, contenido, 'utf8');
  }

  async leer(clave: string): Promise<string> {
    return readFile(this.ruta(clave), 'utf8');
  }
}
