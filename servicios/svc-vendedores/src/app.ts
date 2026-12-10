import express from 'express';
import { rutasAuditoria } from './api/auditoria';
import { manejadorErrores } from './api/usuario';
import { rutasDisputas, rutasVendedores, type Servicios } from './api/rutas';
import type { UnidadDeTrabajo } from './dominio/puertos';
import { medirSolicitudes } from './observabilidad/metricas';
import { SERVICIO } from './observabilidad/log';
import { rutasSalud } from './salud/salud';

export function crearApp(servicios: Servicios & { auditoria?: UnidadDeTrabajo }) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use(medirSolicitudes);
  app.use(rutasSalud());
  app.use('/v1', rutasVendedores(servicios));
  app.use('/v1/disputas', rutasDisputas(servicios));
  // ESC-VEN-11: vista de auditoría de solo lectura para el back-office
  if (servicios.auditoria) app.use('/v1', rutasAuditoria(servicios.auditoria));
  app.use(manejadorErrores(SERVICIO));
  return app;
}
