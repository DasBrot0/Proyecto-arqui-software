// Errores de negocio; la API los traduce a códigos HTTP.
export class SolicitudInvalidaError extends Error {} // 400
export class NoEncontradoError extends Error {} // 404
export class ConflictoError extends Error {} // 409
export class ServicioNoDisponibleError extends Error {} // 503
