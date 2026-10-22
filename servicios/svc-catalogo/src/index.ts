import { crearApp } from './app';

const puerto = Number(process.env.PORT ?? 3000);
crearApp().listen(puerto, () => {
  console.log('svc-catalogo escuchando en el puerto ' + puerto);
});
