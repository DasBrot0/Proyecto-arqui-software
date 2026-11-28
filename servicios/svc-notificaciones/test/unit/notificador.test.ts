import { describe, expect, it, vi } from 'vitest';
import {
  CanalMemoria,
  DirectorioMemoria,
  RegistroEnviosMemoria,
} from '../../src/adaptadores/salida/memoria/memoria';
import {
  ClienteAmbassador,
  DirectorioPedidos,
} from '../../src/adaptadores/salida/rest/clientes-rest';
import { crearEvento } from '../../src/dominio/eventos';
import {
  armarMensajes,
  EnvioRechazadoError,
  EVENTOS_NOTIFICADOS,
} from '../../src/dominio/notificacion';
import { Notificador } from '../../src/dominio/notificador';

const PEDIDO = '11111111-1111-4111-8111-111111111111';

function pagoConfirmado() {
  return crearEvento(
    'PagoConfirmado',
    'svc-pagos',
    {
      pagoId: PEDIDO,
      pedidoId: PEDIDO,
      monto: '59.90',
      moneda: 'PEN',
      confirmadoEn: new Date().toISOString(),
    },
    'c',
  );
}

function entorno() {
  const directorio = new DirectorioMemoria(
    new Map([[PEDIDO, { correo: 'a@example.com', telefono: '+51999999999' }]]),
  );
  const canal = new CanalMemoria();
  const envios = new RegistroEnviosMemoria();
  return { directorio, canal, envios, notificador: new Notificador(directorio, canal, envios) };
}

describe('plantillas', () => {
  it('notifica los eventos de la saga, incluidos DisputaAbierta y ReembolsoEmitido', () => {
    expect(EVENTOS_NOTIFICADOS).toEqual(
      expect.arrayContaining([
        'PagoConfirmado',
        'DisputaAbierta',
        'DisputaResuelta',
        'ReembolsoEmitido',
      ]),
    );
  });

  it('avisa el resultado de una disputa al comprador del pedido', async () => {
    const { notificador, canal } = entorno();
    const evento = crearEvento(
      'DisputaResuelta',
      'svc-vendedores',
      {
        disputaId: '22222222-2222-4222-8222-222222222222',
        subpedidoId: '33333333-3333-4333-8333-333333333333',
        pedidoId: PEDIDO,
        vendedorId: '44444444-4444-4444-8444-444444444444',
        resolucion: 'a_favor_comprador',
      },
      'c',
    );
    const r = await notificador.procesar(evento);
    expect(r.enviados).toBe(2);
    expect(canal.enviados.map((m) => m.plantilla)).toEqual([
      'disputa_resuelta',
      'disputa_resuelta',
    ]);
    expect(canal.enviados[0].datos).toMatchObject({ resolucion: 'a_favor_comprador' });
  });

  it('sin pedidoId (productores anteriores) no puede ubicar al comprador y no envía', async () => {
    const { notificador, canal } = entorno();
    const r = await notificador.procesar(
      crearEvento(
        'DisputaResuelta',
        'svc-vendedores',
        {
          disputaId: '22222222-2222-4222-8222-222222222222',
          subpedidoId: '33333333-3333-4333-8333-333333333333',
          vendedorId: '44444444-4444-4444-8444-444444444444',
          resolucion: 'a_favor_vendedor',
        },
        'c',
      ),
    );
    expect(r.enviados).toBe(0);
    expect(canal.enviados).toHaveLength(0);
  });

  it('arma un mensaje por canal con contacto y clave idempotente', () => {
    const evento = pagoConfirmado();
    const mensajes = armarMensajes(evento, { correo: 'a@example.com' });
    expect(mensajes).toHaveLength(1);
    expect(mensajes[0]).toMatchObject({
      canal: 'correo',
      plantilla: 'pago_confirmado',
      idempotencyKey: `${evento.eventId}:correo`,
    });
    expect(armarMensajes({ ...evento, tipo: 'Otro' }, { correo: 'x' })).toEqual([]);
  });
});

describe('Notificador', () => {
  it('envía por WhatsApp y correo y no repite si el evento llega duplicado', async () => {
    const { notificador, canal } = entorno();
    const evento = pagoConfirmado();
    expect(await notificador.procesar(evento)).toMatchObject({ enviados: 2 });
    expect(await notificador.procesar(evento)).toMatchObject({ enviados: 0, omitidos: 2 });
    expect(canal.enviados).toHaveLength(2);
  });

  it('ante una falla transitoria registra FALLIDO, lanza el error y al reintentar solo envía lo que faltó', async () => {
    const { notificador, canal, envios } = entorno();
    canal.fallar = (m) => (m.canal === 'whatsapp' ? new Error('503') : undefined);
    const evento = pagoConfirmado();
    await expect(notificador.procesar(evento)).rejects.toThrow('503');
    expect(envios.envios.get(`${evento.eventId}:whatsapp`)?.estado).toBe('FALLIDO');
    canal.fallar = undefined;
    expect(await notificador.procesar(evento)).toMatchObject({ enviados: 1, omitidos: 1 });
  });

  it('un rechazo definitivo se descarta sin reintentar', async () => {
    const { notificador, canal, envios } = entorno();
    canal.fallar = () => new EnvioRechazadoError('número inválido');
    const evento = pagoConfirmado();
    expect(await notificador.procesar(evento)).toMatchObject({ rechazados: 2 });
    expect(envios.envios.get(`${evento.eventId}:correo`)?.estado).toBe('DESCARTADO');
  });

  it('omite eventos sin pedido o sin contacto', async () => {
    const { notificador } = entorno();
    const disputa = crearEvento(
      'DisputaAbierta',
      'svc-vendedores',
      { disputaId: PEDIDO, subpedidoId: PEDIDO, vendedorId: PEDIDO, motivo: 'x', abiertaEn: '' },
      'c',
    );
    expect(await notificador.procesar(disputa)).toMatchObject({ enviados: 0 });
    const otro = {
      ...pagoConfirmado(),
      datos: { pedidoId: '22222222-2222-4222-8222-222222222222' },
    };
    expect(await notificador.procesar(otro)).toMatchObject({ enviados: 0 });
  });
});

describe('adaptadores REST', () => {
  const mensaje = armarMensajes(pagoConfirmado(), { correo: 'a@example.com' })[0];

  it('ClienteAmbassador devuelve el id del proveedor', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ proveedorMensajeId: 'p1' })));
    const r = await new ClienteAmbassador('http://localhost:9100', 100, f as never).enviar(mensaje);
    expect(r.proveedorMensajeId).toBe('p1');
  });

  it('ClienteAmbassador distingue fallas transitorias (429/503) de rechazos (4xx)', async () => {
    const con = (status: number) =>
      new ClienteAmbassador('http://x', 100, (async () => new Response('{}', { status })) as never);
    await expect(con(503).enviar(mensaje)).rejects.not.toBeInstanceOf(EnvioRechazadoError);
    await expect(con(429).enviar(mensaje)).rejects.toThrow('429');
    await expect(con(422).enviar(mensaje)).rejects.toBeInstanceOf(EnvioRechazadoError);
  });

  it('DirectorioPedidos consulta la API interna de svc-pedidos', async () => {
    const f = vi.fn(async (url: string) =>
      url.includes(PEDIDO)
        ? new Response(JSON.stringify({ correo: 'a@example.com', telefono: null }))
        : new Response('{}', { status: 404 }),
    );
    const d = new DirectorioPedidos('http://ped', 100, f as never);
    expect(await d.obtener(PEDIDO)).toEqual({ correo: 'a@example.com', telefono: undefined });
    expect(await d.obtener('otro')).toBeNull();
    const caido = new DirectorioPedidos(
      'http://ped',
      100,
      (async () => new Response('', { status: 500 })) as never,
    );
    await expect(caido.obtener(PEDIDO)).rejects.toThrow('500');
  });
});
