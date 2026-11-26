import { createHmac, timingSafeEqual } from 'node:crypto';

// Firma HMAC-SHA256 (hex) del cuerpo crudo de un webhook de la pasarela (ESC-PAG-06).
export function firmarCuerpo(cuerpo: Buffer | string, secreto: string): string {
  return createHmac('sha256', secreto).update(cuerpo).digest('hex');
}

// Comparación en tiempo constante; acepta el prefijo opcional "sha256=".
export function firmaValida(
  cuerpo: Buffer | string,
  firma: string | undefined,
  secreto: string,
): boolean {
  if (!firma || !secreto) return false;
  const recibida = Buffer.from(firma.replace(/^sha256=/, ''), 'hex');
  const esperada = Buffer.from(firmarCuerpo(cuerpo, secreto), 'hex');
  return recibida.length === esperada.length && timingSafeEqual(recibida, esperada);
}
