// Errores de dominio; la API los traduce a códigos HTTP.
export class SolicitudInvalidaError extends Error {} // 400
export class NoAutorizadoError extends Error {} // 403
export class NoEncontradoError extends Error {} // 404 (también ante recursos de otro usuario)
export class ConflictoError extends Error {} // 409
export class ReglaNegocioError extends Error {} // 422

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function esUuid(valor: unknown): valor is string {
  return typeof valor === 'string' && UUID.test(valor);
}

export function exigirUuid(valor: unknown, campo: string): string {
  if (!esUuid(valor)) throw new SolicitudInvalidaError(`${campo} debe ser un UUID`);
  return valor;
}

export function exigirTexto(valor: unknown, campo: string, maximo = 2000): string {
  if (typeof valor !== 'string' || valor.trim() === '') {
    throw new SolicitudInvalidaError(`${campo} es obligatorio`);
  }
  if (valor.length > maximo) {
    throw new SolicitudInvalidaError(`${campo} admite como máximo ${maximo} caracteres`);
  }
  return valor.trim();
}
