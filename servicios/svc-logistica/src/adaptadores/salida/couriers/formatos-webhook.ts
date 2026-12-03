import { exigirTexto, SolicitudInvalidaError } from '../../../dominio/errores';
import { leerEvidencia, leerFecha } from '../../../dominio/envios';
import type { NotificacionCourier } from '../../../dominio/puertos';

// ESC-LOG-07 (interoperabilidad), DEC-24 de la iteración 3 (9.4.3).
// Lectores del webhook de cada courier (ADR-TAC-LOG-07: adaptar la interfaz). Cada courier envía
// su propio JSON; su adaptador lo convierte en una NotificacionCourier. El estado sigue en el
// vocabulario del courier: la traducción al modelo común la hace la tabla equivalencia_estado.
export type LectorWebhook = (cuerpo: Record<string, unknown>) => NotificacionCourier;

// Rápido Express y Provincia Cargo: {guia, estado, fecha, evidencia?: {tipo, ref}}
export const webhookEstandar: LectorWebhook = (cuerpo) => ({
  guia: exigirTexto(cuerpo.guia, 'guia', 100),
  estadoExterno: exigirTexto(cuerpo.estado, 'estado', 100),
  fecha: leerFecha(cuerpo.fecha),
  evidencia: leerEvidencia(cuerpo.evidencia),
});

// Andino Envíos: {numero_guia, situacion, fecha_hora, prueba?: {clase: FOTO|FIRMA|CODIGO, enlace}}
export const webhookAndino: LectorWebhook = (cuerpo) => {
  const prueba = cuerpo.prueba as { clase?: unknown; enlace?: unknown } | undefined | null;
  if (prueba !== undefined && prueba !== null && typeof prueba !== 'object') {
    throw new SolicitudInvalidaError('prueba debe ser un objeto');
  }
  return {
    guia: exigirTexto(cuerpo.numero_guia, 'numero_guia', 100),
    estadoExterno: exigirTexto(cuerpo.situacion, 'situacion', 100),
    fecha: leerFecha(cuerpo.fecha_hora),
    evidencia: prueba
      ? leerEvidencia({ tipo: String(prueba.clase ?? '').toLowerCase(), ref: prueba.enlace })
      : undefined,
  };
};
