import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { aplicarMigraciones } from '../../src/adaptadores/salida/postgres/migraciones';
import { crearPool } from '../../src/adaptadores/salida/postgres/pool';
import { RegistroEnviosPg } from '../../src/adaptadores/salida/postgres/registro-envios-pg';
import { crearApp } from '../../src/app';
import { postgresDisponible, URL_PRUEBAS } from './entorno';

describe('HTTP de svc-notificaciones', () => {
  it('expone salud y métricas', async () => {
    const app = crearApp();
    expect((await request(app).get('/salud')).body).toEqual({ estado: 'ok' });
    expect((await request(app).get('/metricas')).text).toContain('notificaciones_procesadas_total');
  });
});

// Requiere `docker compose up -d`; si PostgreSQL no responde, se salta.
const disponible = await postgresDisponible();

describe.skipIf(!disponible)('registro de envíos en PostgreSQL', () => {
  const pool = crearPool(URL_PRUEBAS);
  afterAll(() => pool.end());

  it('registra el envío y lo reconoce como ya enviado', async () => {
    pool.on('connect', (c) => void c.query('SET search_path TO notificaciones'));
    await pool.query('CREATE SCHEMA IF NOT EXISTS notificaciones');
    await aplicarMigraciones(pool);
    const registro = new RegistroEnviosPg(pool);
    const eventId = crypto.randomUUID();
    const base = {
      eventId,
      tipo: 'PagoConfirmado',
      canal: 'correo' as const,
      destinatario: 'a@b.pe',
    };
    await registro.registrar({ ...base, estado: 'FALLIDO', error: 'x' });
    expect(await registro.yaEnviado(eventId, 'correo')).toBe(false);
    await registro.registrar({ ...base, estado: 'ENVIADO', proveedorMensajeId: 'p1' });
    expect(await registro.yaEnviado(eventId, 'correo')).toBe(true);
  });
});
