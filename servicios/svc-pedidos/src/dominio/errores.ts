// Errores de negocio; la API los traduce a códigos HTTP.
export class SolicitudInvalidaError extends Error {} // 400
export class NoEncontradoError extends Error {} // 404
export class ConflictoError extends Error {} // 409
export class ServicioNoDisponibleError extends Error {} // 503

// 409 con los precios vigentes: el monto enviado por el cliente no coincide con el Catálogo (ESC-PED-05)
// ADR-TAC-PED-05: se responde con los precios vigentes para que la web muestre «El precio cambió».
export class PrecioNoCoincideError extends ConflictoError {
  constructor(
    readonly preciosVigentes: {
      productoId: string;
      precioEnviado: string;
      precioVigente: string;
    }[],
  ) {
    super('El precio de uno o más productos cambió; revise los precios vigentes');
  }
}
