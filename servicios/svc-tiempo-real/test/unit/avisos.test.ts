import type { ConsumeMessage } from 'amqplib';
import { describe, expect, it, vi } from 'vitest';
import { crearManejador, COLA_TIEMPO_REAL } from '../../src/adaptadores/entrada/consumidor-avisos';
import { procesarMensaje } from '../../src/adaptadores/entrada/consumidor-eventos';
import { CanalApiGateway } from '../../src/adaptadores/salida/canal/canal-apigateway';
import {
  VerificadorCognito,
  VerificadorLocal,
} from '../../src/adaptadores/salida/identidad/verificadores';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { RegistroConexionesMemoria } from '../../src/adaptadores/salida/memoria/registro-memoria';
import {
  RegistroConexionesRedis,
  type ClienteRedisConexiones,
} from '../../src/adaptadores/salida/redis/registro-redis';
import { AvisosTiempoReal, destinatarios } from '../../src/dominio/avisos';
import { crearEvento } from '../../src/dominio/eventos';
import {
  NoAutorizadoError,
  SolicitudInvalidaError,
  type CanalTiempoReal,
  type MensajeTiempoReal,
} from '../../src/dominio/puertos';

const VENDEDOR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTRO_VENDEDOR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const COMPRADOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID = '11111111-1111-4111-8111-111111111111';

const subpedidoCreado = (vendedorId = VENDEDOR) =>
  crearEvento(
    'SubpedidoCreado',
    'svc-pedidos',
    {
      subpedidoId: ID,
      pedidoId: ID,
      vendedorId,
      direccionEntrega: { distrito: 'Miraflores', direccion: 'Av. Larco 123' },
      items: [{ productoId: ID, cantidad: 1 }],
    },
    'c',
  );

class CanalFalso implements CanalTiempoReal {
  readonly enviados: { connectionId: string; mensaje: MensajeTiempoReal }[] = [];
  desconectadas = new Set<string>();
  rotas = new Set<string>();
  async enviar(connectionId: string, mensaje: MensajeTiempoReal) {
    if (this.rotas.has(connectionId)) throw new Error('timeout');
    if (this.desconectadas.has(connectionId)) return 'desconectada' as const;
    this.enviados.push({ connectionId, mensaje });
    return 'enviado' as const;
  }
}

function crear() {
  const registro = new RegistroConexionesMemoria();
  const canal = new CanalFalso();
  const avisos = new AvisosTiempoReal(registro, canal, new VerificadorLocal());
  return { registro, canal, avisos };
}

describe('destinatarios por evento', () => {
  it('SubpedidoCreado → vendedor; PagoConfirmado → vendedorIds; disputas → ambas partes', () => {
    expect(destinatarios(subpedidoCreado())).toEqual([VENDEDOR]);
    const pago = (extra: object) =>
      crearEvento('PagoConfirmado', 'svc-pagos', { pagoId: ID, pedidoId: ID, ...extra }, 'c');
    expect(destinatarios(pago({ vendedorIds: [VENDEDOR, OTRO_VENDEDOR, VENDEDOR] }))).toEqual([
      VENDEDOR,
      OTRO_VENDEDOR,
    ]);
    expect(destinatarios(pago({}))).toEqual([]); // sin vendedorIds se descarta
    const disputa = crearEvento(
      'DisputaResuelta',
      'svc-vendedores',
      { disputaId: ID, subpedidoId: ID, vendedorId: VENDEDOR, compradorId: COMPRADOR },
      'c',
    );
    expect(destinatarios(disputa)).toEqual([VENDEDOR, COMPRADOR]);
  });
});

describe('AvisosTiempoReal', () => {
  it('registra, renueva y borra conexiones; rechaza identidades inválidas', async () => {
    const { avisos, registro } = crear();
    expect(await avisos.conectar('abc=', { usuarioId: VENDEDOR })).toBe(VENDEDOR);
    expect(await avisos.ping('abc=')).toBe(true);
    await avisos.desconectar('abc=');
    expect(await avisos.ping('abc=')).toBe(false);
    expect(registro.conexiones.size).toBe(0);
    await expect(avisos.conectar('abc=', {})).rejects.toThrow(NoAutorizadoError);
    await expect(avisos.conectar('a b', { usuarioId: VENDEDOR })).rejects.toThrow(
      SolicitudInvalidaError,
    );
  });

  it('envía {tipo, datos, ocurridoEn} solo a las conexiones del destinatario (ESC-TRE-03)', async () => {
    const { avisos, canal } = crear();
    await avisos.conectar('v1', { usuarioId: VENDEDOR });
    await avisos.conectar('v2', { usuarioId: VENDEDOR });
    await avisos.conectar('otro', { usuarioId: OTRO_VENDEDOR });
    const evento = subpedidoCreado();
    const r = await avisos.difundir(evento);
    expect(r).toEqual({ destinatarios: 1, enviados: 2, desconectadas: 0, fallidos: 0 });
    expect(canal.enviados.map((e) => e.connectionId).sort()).toEqual(['v1', 'v2']);
    expect(canal.enviados[0].mensaje).toEqual({
      tipo: 'SubpedidoCreado',
      datos: evento.datos,
      ocurridoEn: evento.ocurridoEn,
    });
  });

  it('410 Gone borra la conexión; un fallo no detiene a las demás', async () => {
    const fallas = vi.fn();
    const registro = new RegistroConexionesMemoria();
    const canal = new CanalFalso();
    const avisos = new AvisosTiempoReal(registro, canal, new VerificadorLocal(), fallas);
    for (const c of ['muerta', 'rota', 'viva']) await avisos.conectar(c, { usuarioId: VENDEDOR });
    canal.desconectadas.add('muerta');
    canal.rotas.add('rota');
    const r = await avisos.difundir(subpedidoCreado());
    expect(r).toMatchObject({ enviados: 1, desconectadas: 1, fallidos: 1 });
    expect(registro.conexiones.has('muerta')).toBe(false);
    expect(registro.conexiones.has('rota')).toBe(true);
    expect(fallas).toHaveBeenCalledOnce();
  });
});

describe('Consumidor de tiempo-real.eventos', () => {
  const mensaje = (contenido: unknown) =>
    ({
      content: Buffer.from(JSON.stringify(contenido)),
      properties: { headers: {} },
    }) as unknown as ConsumeMessage;

  it('valida el evento contra su contrato, difunde y confirma; inválido va a la DLQ', async () => {
    const { avisos, canal } = crear();
    await avisos.conectar('v1', { usuarioId: VENDEDOR });
    const canalAmqp = { ack: vi.fn(), nack: vi.fn(), sendToQueue: vi.fn() };
    const opciones = {
      cola: COLA_TIEMPO_REAL,
      validador: new ValidadorEventos(),
      manejadores: { SubpedidoCreado: crearManejador(avisos) },
    };
    await procesarMensaje(canalAmqp, mensaje(subpedidoCreado()), opciones);
    expect(canalAmqp.ack).toHaveBeenCalledOnce();
    expect(canal.enviados).toHaveLength(1);
    await procesarMensaje(canalAmqp, mensaje({ tipo: 'SubpedidoCreado', version: 1 }), opciones);
    expect(canalAmqp.nack).toHaveBeenCalledWith(expect.anything(), false, false);
  });

  it('acepta PagoConfirmado con vendedorIds y DisputaResuelta con compradorId (contratos)', () => {
    const validador = new ValidadorEventos();
    expect(() =>
      validador.validar(
        crearEvento(
          'PagoConfirmado',
          'svc-pagos',
          {
            pagoId: ID,
            pedidoId: ID,
            monto: '10.00',
            moneda: 'PEN',
            confirmadoEn: new Date().toISOString(),
            vendedorIds: [VENDEDOR],
          },
          'c',
        ),
      ),
    ).not.toThrow();
    expect(() =>
      validador.validar(
        crearEvento(
          'DisputaResuelta',
          'svc-vendedores',
          {
            disputaId: ID,
            subpedidoId: ID,
            vendedorId: VENDEDOR,
            compradorId: COMPRADOR,
            resolucion: 'a_favor_vendedor',
          },
          'c',
        ),
      ),
    ).not.toThrow();
  });
});

describe('Adaptadores', () => {
  it('RegistroConexionesRedis usa ws:usuario:{id} y ws:conexion:{id} con TTL de 7200 s', async () => {
    const kv = new Map<string, string>();
    const sets = new Map<string, Set<string>>();
    const ttl = new Map<string, number>();
    const redis: ClienteRedisConexiones = {
      sadd: async (k, m) => (sets.set(k, (sets.get(k) ?? new Set()).add(m)), 1),
      srem: async (k, m) => Number(sets.get(k)?.delete(m)),
      smembers: async (k) => [...(sets.get(k) ?? [])],
      expire: async (k, s) => (ttl.set(k, s), 1),
      set: async (k, v, _m, s) => (kv.set(k, v), ttl.set(k, s), 'OK'),
      get: async (k) => kv.get(k) ?? null,
      del: async (k) => Number(kv.delete(k)),
    };
    const r = new RegistroConexionesRedis(redis);
    await r.registrar('c1', VENDEDOR);
    expect(kv.get('ws:conexion:c1')).toBe(VENDEDOR);
    expect(await r.conexionesDe(VENDEDOR)).toEqual(['c1']);
    expect(ttl.get(`ws:usuario:${VENDEDOR}`)).toBe(7200);
    ttl.clear();
    expect(await r.renovar('c1')).toBe(true);
    expect([...ttl.keys()].sort()).toEqual(['ws:conexion:c1', `ws:usuario:${VENDEDOR}`]);
    await r.eliminar('c1');
    expect(await r.conexionesDe(VENDEDOR)).toEqual([]);
    expect(await r.renovar('c1')).toBe(false);
  });

  it('CanalApiGateway hace POST @connections y trata 410 Gone como desconectada', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'GoneException' }))
      .mockRejectedValueOnce(Object.assign(new Error('x'), { $metadata: { httpStatusCode: 500 } }));
    const canal = new CanalApiGateway('https://api.example/prod', { send });
    const mensaje = { tipo: 'SubpedidoCreado', datos: {}, ocurridoEn: 'x' };
    expect(await canal.enviar('c1', mensaje)).toBe('enviado');
    const comando = send.mock.calls[0][0] as { input: { ConnectionId: string; Data: Uint8Array } };
    expect(comando.input.ConnectionId).toBe('c1');
    expect(JSON.parse(new TextDecoder().decode(comando.input.Data))).toEqual(mensaje);
    expect(await canal.enviar('c2', mensaje)).toBe('desconectada');
    await expect(canal.enviar('c3', mensaje)).rejects.toThrow('x');
  });

  it('VerificadorCognito usa el sub del JWT válido; VerificadorLocal exige un UUID', async () => {
    const verify = vi.fn(async (t: string) => {
      if (t !== 'valido') throw new Error('firma inválida');
      return { sub: VENDEDOR };
    });
    const cognito = new VerificadorCognito('sa-east-1_x', 'cliente', { verify });
    expect(await cognito.usuarioDe({ token: 'valido' })).toBe(VENDEDOR);
    await expect(cognito.usuarioDe({ token: 'malo' })).rejects.toThrow('firma');
    await expect(cognito.usuarioDe({ usuarioId: VENDEDOR })).rejects.toThrow('token');
    const local = new VerificadorLocal();
    expect(await local.usuarioDe({ usuarioId: VENDEDOR.toUpperCase() })).toBe(VENDEDOR);
    await expect(local.usuarioDe({ usuarioId: 'x' })).rejects.toThrow();
  });
});
