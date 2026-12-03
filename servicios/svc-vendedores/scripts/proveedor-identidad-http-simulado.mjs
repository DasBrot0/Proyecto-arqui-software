// Proveedor externo de identidad simulado por HTTP (demo local de ESC-VEN-10).
// Implementa el contrato que espera ProveedorIdentidadHttp:
//   POST /verificaciones {tipoDocumento, numeroDocumento, nombre} -> 200 {coincide, motivo?}
// Reglas: un documento que termina en 9 no coincide; con CAIDO=1 responde 503 (ESC-VEN-01).
// Uso: node servicios/svc-vendedores/scripts/proveedor-identidad-http-simulado.mjs  (puerto 4010)
import { createServer } from 'node:http';

const puerto = Number(process.env.PUERTO ?? 4010);
const caido = process.env.CAIDO === '1';

createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/verificaciones') {
    res.writeHead(404).end();
    return;
  }
  let cuerpo = '';
  req.on('data', (parte) => (cuerpo += parte));
  req.on('end', () => {
    let datos;
    try {
      datos = JSON.parse(cuerpo);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const numero = String(datos.numeroDocumento ?? '');
    console.log(`POST /verificaciones ${datos.tipoDocumento} ***${numero.slice(-2)}`);
    if (caido) {
      res.writeHead(503).end();
      return;
    }
    const respuesta = numero.endsWith('9')
      ? { coincide: false, motivo: 'Titular distinto en la fuente oficial (proveedor HTTP)' }
      : { coincide: true };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(respuesta));
  });
}).listen(puerto, () => console.log(`Proveedor de identidad HTTP simulado en :${puerto}`));
