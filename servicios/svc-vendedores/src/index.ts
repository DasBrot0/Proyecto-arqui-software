import express from 'express';

const app = express();

// Único endpoint por ahora; la lógica de negocio se agregará después.
app.get('/salud', (_req, res) => {
  res.json({ estado: 'ok' });
});

const puerto = Number(process.env.PORT ?? 3000);
app.listen(puerto, () => {
  console.log('svc-vendedores escuchando en el puerto ' + puerto);
});
