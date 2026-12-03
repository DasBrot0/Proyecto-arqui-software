import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import type { CifradorDocumentos } from '../../../dominio/puertos';

// ESC-VEN-11 (seguridad): una copia robada de la base no tiene DNI/RUC legibles y la etiqueta
// GCM detecta cualquier alteración al descifrar. Táctica «Cifrar datos», DEC-39.
// Cifrado por campo AES-256-GCM (ADR-TAC-VEN-11). En producción la clave maestra se lee de
// AWS Secrets Manager (SECRETO_CLAVE_MAESTRA); en desarrollo, de CLAVE_MAESTRA_DOCUMENTOS.
// De la clave maestra se derivan dos claves: una para cifrar y otra para el índice ciego.
export class CifradorAesGcm implements CifradorDocumentos {
  private readonly claveCifrado: Buffer;
  private readonly claveIndice: Buffer;

  constructor(claveMaestra: string) {
    if (!claveMaestra || claveMaestra.length < 16) {
      throw new Error('La clave maestra de cifrado debe tener al menos 16 caracteres');
    }
    this.claveCifrado = createHash('sha256').update(`cifrado:${claveMaestra}`).digest();
    this.claveIndice = createHash('sha256').update(`indice:${claveMaestra}`).digest();
  }

  cifrar(texto: string): string {
    const iv = randomBytes(12);
    const cifrador = createCipheriv('aes-256-gcm', this.claveCifrado, iv);
    const datos = Buffer.concat([cifrador.update(texto, 'utf8'), cifrador.final()]);
    // iv.etiqueta.datos en base64
    return [iv, cifrador.getAuthTag(), datos].map((b) => b.toString('base64')).join('.');
  }

  descifrar(cifrado: string): string {
    const [iv, etiqueta, datos] = cifrado.split('.').map((p) => Buffer.from(p, 'base64'));
    const descifrador = createDecipheriv('aes-256-gcm', this.claveCifrado, iv);
    descifrador.setAuthTag(etiqueta);
    return Buffer.concat([descifrador.update(datos), descifrador.final()]).toString('utf8');
  }

  // Índice ciego: HMAC determinista que permite comparar documentos sin descifrarlos
  indiceCiego(texto: string): string {
    return createHmac('sha256', this.claveIndice).update(texto).digest('hex');
  }
}
