import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { CifradorAesGcm } from '../../src/adaptadores/salida/cifrado/cifrador-aes';
import { AlmacenVendedoresMemoria } from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { ProveedorIdentidadSimulado } from '../../src/adaptadores/salida/terceros/proveedor-identidad-simulado';
import { crearApp } from '../../src/app';
import { ServicioDisputas } from '../../src/dominio/disputas';
import { crearEvento } from '../../src/dominio/eventos';
import { ServicioResenas } from '../../src/dominio/resenas';
import { ServicioVendedores } from '../../src/dominio/vendedores';

const validador = new ValidadorEventos();

function crear() {
  const almacen = new AlmacenVendedoresMemoria(validador);
  const vendedores = new ServicioVendedores(
    almacen,
    new ProveedorIdentidadSimulado(),
    new CifradorAesGcm(randomUUID()),
  );
  const resenas = new ServicioResenas(almacen);
  const disputas = new ServicioDisputas(almacen, 7);
  return { almacen, vendedores, resenas, app: crearApp({ vendedores, resenas, disputas }) };
}

describe('API de svc-vendedores', () => {
  it('GET /salud y /metricas', async () => {
    const { app } = crear();
    expect((await request(app).get('/salud')).body).toEqual({ estado: 'ok' });
    expect((await request(app).get('/metricas')).text).toContain('http_solicitudes_total');
  });

  it('registro, verificación, perfil y suspensión', async () => {
    const { app, vendedores, almacen } = crear();
    const id = randomUUID();
    const analista = randomUUID();
    expect((await request(app).post('/v1/vendedores').send({})).status).toBe(401);
    const res = await request(app)
      .post('/v1/vendedores')
      .set('X-Usuario-Id', id)
      .send({ nombre: 'Tienda', tipoDocumento: 'DNI', numeroDocumento: '12345678' });
    expect(res.status).toBe(202);
    expect(
      (
        await request(app)
          .post('/v1/vendedores')
          .set('X-Usuario-Id', randomUUID())
          .send({ nombre: 'T', tipoDocumento: 'DNI', numeroDocumento: '1' })
      ).status,
    ).toBe(400);
    await vendedores.verificarPendientes();
    const yo = await request(app).get('/v1/vendedores/yo').set('X-Usuario-Id', id);
    expect(yo.body.estado).toBe('VERIFICADO');
    expect((await request(app).get(`/v1/vendedores/${id}/habilitado`)).body).toEqual({
      puedePublicar: true,
    });
    const perfil = await request(app).get(`/v1/vendedores/${id}`);
    expect(perfil.body).toMatchObject({ estado: 'VERIFICADO', reputacion: { cantidad: 0 } });
    expect(perfil.body.documentoCifrado).toBeUndefined();

    // Solo el analista suspende
    const sinRol = await request(app)
      .post(`/v1/vendedores/${id}/suspension`)
      .set('X-Usuario-Id', analista)
      .send({ motivo: 'fraude' });
    expect(sinRol.status).toBe(403);
    const susp = await request(app)
      .post(`/v1/vendedores/${id}/suspension`)
      .set('X-Usuario-Id', analista)
      .set('X-Rol', 'analista')
      .send({ motivo: 'fraude' });
    expect(susp.body.estado).toBe('SUSPENDIDO');
    expect(almacen.eventos[0].tipo).toBe('VendedorSuspendido');
    const obs = await request(app)
      .get('/v1/vendedores/observados')
      .set('X-Usuario-Id', analista)
      .set('X-Rol', 'analista');
    expect(obs.body.items).toEqual([]);
    const rev = await request(app)
      .post(`/v1/vendedores/${id}/revision`)
      .set('X-Usuario-Id', analista)
      .set('X-Rol', 'analista')
      .send({ aprobar: true });
    expect(rev.status).toBe(422);
  });

  it('flujo de reseña y disputa sobre un subpedido entregado', async () => {
    const { app, resenas, almacen } = crear();
    const comprador = randomUUID();
    const analista = randomUUID();
    const subpedidoId = randomUUID();
    const vendedorId = randomUUID();
    await resenas.registrarEntrega(
      crearEvento(
        'EntregaConfirmada',
        'svc-logistica',
        {
          subpedidoId,
          pedidoId: randomUUID(),
          vendedorId,
          compradorId: comprador,
          entregadoEn: new Date().toISOString(),
          evidencia: { tipo: 'codigo', ref: '1234' },
        },
        'PED-1',
      ),
    );
    const resena = await request(app)
      .post('/v1/resenas')
      .set('X-Usuario-Id', comprador)
      .send({ subpedidoId, calificacion: 5, comentario: 'Excelente' });
    expect(resena.status).toBe(201);
    expect(
      (await request(app).get(`/v1/vendedores/${vendedorId}/resenas`)).body.items,
    ).toHaveLength(1);

    const abierta = await request(app)
      .post('/v1/disputas')
      .set('X-Usuario-Id', comprador)
      .send({ subpedidoId, motivo: 'No funciona' });
    expect(abierta.status).toBe(201);
    const id = abierta.body.id;
    expect(
      (await request(app).get(`/v1/disputas/${id}`).set('X-Usuario-Id', randomUUID())).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/v1/disputas/${id}/mensajes`)
          .set('X-Usuario-Id', vendedorId)
          .send({ texto: 'Se probó antes del envío' })
      ).status,
    ).toBe(201);
    const lista = await request(app)
      .get('/v1/disputas')
      .set('X-Usuario-Id', analista)
      .set('X-Rol', 'analista');
    expect(lista.body.items).toHaveLength(1);
    const resuelta = await request(app)
      .post(`/v1/disputas/${id}/resolucion`)
      .set('X-Usuario-Id', analista)
      .set('X-Rol', 'analista')
      .send({ resolucion: 'a_favor_comprador' });
    expect(resuelta.body.estado).toBe('RESUELTA');
    expect(almacen.eventos.map((e) => e.tipo)).toEqual(['DisputaAbierta', 'DisputaResuelta']);
    const otra = await request(app)
      .post(`/v1/disputas/${id}/resolucion`)
      .set('X-Usuario-Id', analista)
      .set('X-Rol', 'analista')
      .send({ resolucion: 'a_favor_comprador' });
    expect(otra.status).toBe(409);
  });

  it('responde 400 ante JSON inválido y 500 ante errores no controlados', async () => {
    const { app } = crear();
    const malo = await request(app)
      .post('/v1/resenas')
      .set('X-Usuario-Id', randomUUID())
      .set('content-type', 'application/json')
      .send('{malo');
    expect(malo.status).toBe(400);
    const roto = crearApp({
      vendedores: {
        perfil: async () => {
          throw new Error('base caída');
        },
      } as unknown as ServicioVendedores,
      resenas: {} as ServicioResenas,
      disputas: {} as ServicioDisputas,
    });
    expect((await request(roto).get(`/v1/vendedores/${randomUUID()}`)).status).toBe(500);
  });
});
