import express from 'express';
import { manejadorErrores } from './api/usuario';
import { rutasDisputas, rutasVendedores, type Servicios } from './api/rutas';
import { medirSolicitudes } from './observabilidad/metricas';
import { SERVICIO } from './observabilidad/log';
import { rutasSalud } from './salud/salud';

export function crearApp(servicios: Servicios) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use(medirSolicitudes);
  app.use(rutasSalud());
  app.use('/v1', rutasVendedores(servicios));
  app.use('/v1/disputas', rutasDisputas(servicios));
  app.use(manejadorErrores(SERVICIO));
  return app;
}
