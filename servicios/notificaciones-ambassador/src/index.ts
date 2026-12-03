import { crearApp } from './app';
import { crearProveedores, leerPolitica, puerto } from './config';
import { EnviadorResiliente } from './enviador';
import { log } from './observabilidad/log';

// Sidecar de svc-notificaciones (patrón Ambassador): misma tarea ECS, misma interfaz de red.
const enviador = new EnviadorResiliente(crearProveedores(), leerPolitica());
crearApp(enviador).listen(puerto, '127.0.0.1', () => {
  log('info', `notificaciones-ambassador escuchando en el puerto ${puerto}`);
});
