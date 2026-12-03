import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CifradorAesGcm } from '../../src/adaptadores/salida/cifrado/cifrador-aes';
import {
  CourierApiSimulado,
  CourierArchivo,
} from '../../src/adaptadores/salida/couriers/adaptadores-simulados';
import { FachadaCourier } from '../../src/adaptadores/salida/couriers/fachada-courier';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { AlmacenLogisticaPg } from '../../src/adaptadores/salida/postgres/almacen-pg';
import { aplicarMigraciones } from '../../src/adaptadores/salida/postgres/migraciones';
import { crearPool } from '../../src/adaptadores/salida/postgres/pool';
import { ServicioCotizacion } from '../../src/dominio/cotizacion';
import { ServicioEnvios } from '../../src/dominio/envios';
import { postgresDisponible, URL_PRUEBAS } from './entorno';
import { subpedidoCreado } from '../unit/ayudas';

// Requiere `docker compose up -d` (base logistica); se salta si PostgreSQL no responde.
describe.skipIf(!(await postgresDisponible()))('svc-logistica sobre PostgreSQL', () => {
  const pool = crearPool(URL_PRUEBAS);
  const uow = new AlmacenLogisticaPg(pool, new ValidadorEventos());
  const envios = new ServicioEnvios(
    uow,
    new FachadaCourier(
      {
        'courier-rapido': new CourierApiSimulado('RAP'),
        'courier-andino': new CourierApiSimulado('AND'),
      },
      new CourierArchivo(),
    ),
    new CifradorAesGcm(randomUUID()),
  );

  beforeAll(async () => {
    await aplicarMigraciones(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('cotiza con las tarifas sembradas', async () => {
    const r = await new ServicioCotizacion(uow).cotizar({
      distritoOrigen: 'Miraflores',
      distritoDestino: 'Lince',
      items: [{ cantidad: 1 }],
    });
    expect(r.moneda).toBe('PEN');
  });

  it('asigna, entrega y escribe EntregaConfirmada en el outbox una sola vez', async () => {
    const evento = subpedidoCreado('Lince');
    const envio = (await envios.alCrearSubpedido(evento))!;
    expect(envio.estado).toBe('GUIA_GENERADA');
    expect(await envios.alCrearSubpedido(evento)).toBeNull();
    const base = {
      courierId: envio.courierId!,
      guia: envio.guia!,
      estadoOriginal: null,
      fecha: new Date(),
    };
    await envios.aplicarEstado({ ...base, estado: 'RECOGIDO' });
    await envios.aplicarEstado({ ...base, estado: 'EN_TRANSITO' });
    const evidencia = { tipo: 'foto' as const, ref: 'x' };
    expect(await envios.aplicarEstado({ ...base, estado: 'ENTREGADO', evidencia })).toBe(
      'aplicado',
    );
    expect(await envios.aplicarEstado({ ...base, estado: 'ENTREGADO', evidencia })).toBe(
      'ignorado',
    );
    const { rows } = await pool.query(
      "SELECT 1 FROM outbox WHERE tipo = 'EntregaConfirmada' AND contenido->'datos'->>'subpedidoId' = $1",
      [envio.subpedidoId],
    );
    expect(rows).toHaveLength(1);
  });
});
