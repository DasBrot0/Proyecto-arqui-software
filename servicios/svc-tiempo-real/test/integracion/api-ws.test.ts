import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { CanalLocal } from '../../src/adaptadores/salida/canal/canal-local';
import { VerificadorLocal } from '../../src/adaptadores/salida/identidad/verificadores';
import { RegistroConexionesMemoria } from '../../src/adaptadores/salida/memoria/registro-memoria';
import { crearApp } from '../../src/app';
import { AvisosTiempoReal } from '../../src/dominio/avisos';
import { crearEvento } from '../../src/dominio/eventos';

const VENDEDOR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ID = '11111111-1111-4111-8111-111111111111';

describe('API de conexiones (integraciones de la WebSocket API)', () => {
  const registro = new RegistroConexionesMemoria();
  const app = crearApp(new AvisosTiempoReal(registro, new CanalLocal(), new VerificadorLocal()));

  it('$connect registra (200) o rechaza (401); ping renueva; $disconnect borra', async () => {
    const ok = await request(app)
      .post(`/v1/conexiones?usuarioId=${VENDEDOR}`)
      .set('X-Connection-Id', 'Abc123=');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ connectionId: 'Abc123=', usuarioId: VENDEDOR });
    expect((await request(app).post('/v1/conexiones/Abc123=/ping')).body).toEqual({ tipo: 'pong' });
    expect((await request(app).delete('/v1/conexiones/Abc123=')).status).toBe(204);
    expect((await request(app).post('/v1/conexiones/Abc123=/ping')).status).toBe(404);
    const sinUsuario = await request(app).post('/v1/conexiones').send({ connectionId: 'X1' });
    expect(sinUsuario.status).toBe(401);
    expect((await request(app).post('/v1/conexiones?usuarioId=' + VENDEDOR)).status).toBe(400);
    expect((await request(app).get('/metricas')).text).toContain('tiempo_real_conexiones_total');
  });
});

describe('Canal local (servidor ws, CANAL_TIEMPO_REAL=local)', () => {
  const registro = new RegistroConexionesMemoria();
  const canal = new CanalLocal();
  const avisos = new AvisosTiempoReal(registro, canal, new VerificadorLocal());
  afterAll(() => canal.detener());

  it('conecta con ?usuarioId=, recibe el aviso de SubpedidoCreado, responde pong y limpia al cerrar', async () => {
    const servidor = await canal.iniciar(0, avisos);
    const puerto = (servidor.address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${puerto}/?usuarioId=${VENDEDOR}`);
    const recibidos: { tipo: string; datos: Record<string, unknown> }[] = [];
    const esperar = (tipo: string) =>
      new Promise<void>((resolver) => {
        const revisar = () =>
          recibidos.some((m) => m.tipo === tipo) ? resolver() : setTimeout(revisar, 5);
        revisar();
      });
    ws.on('message', (d) => recibidos.push(JSON.parse(String(d))));
    await esperar('Conectado');
    expect(await registro.conexionesDe(VENDEDOR)).toHaveLength(1);

    await avisos.difundir(
      crearEvento(
        'SubpedidoCreado',
        'svc-pedidos',
        {
          subpedidoId: ID,
          pedidoId: ID,
          vendedorId: VENDEDOR,
          direccionEntrega: { distrito: 'Lima', direccion: 'x' },
          items: [{ productoId: ID, cantidad: 1 }],
        },
        'c',
      ),
    );
    await esperar('SubpedidoCreado');
    expect(recibidos.find((m) => m.tipo === 'SubpedidoCreado')?.datos.subpedidoId).toBe(ID);

    ws.send(JSON.stringify({ accion: 'ping' }));
    await esperar('pong');

    ws.close();
    await new Promise<void>((resolver) => {
      const revisar = async () =>
        (await registro.conexionesDe(VENDEDOR)).length === 0 ? resolver() : setTimeout(revisar, 5);
      void revisar();
    });
  });

  it('rechaza la conexión sin usuarioId válido (código 4401)', async () => {
    const servidor = await new CanalLocal().iniciar(0, avisos);
    const puerto = (servidor.address() as AddressInfo).port;
    const codigo = await new Promise<number>((resolver) => {
      const ws = new WebSocket(`ws://127.0.0.1:${puerto}/`);
      ws.on('close', (c) => resolver(c));
    });
    expect(codigo).toBe(4401);
    await new Promise((r) => servidor.close(r));
  });
});
