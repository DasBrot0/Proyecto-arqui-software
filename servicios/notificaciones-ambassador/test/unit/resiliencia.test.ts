import { describe, expect, it, vi } from 'vitest';
import { crearProveedores, leerPolitica } from '../../src/config';
import {
  ErrorProveedor,
  MensajeInvalidoError,
  validarMensaje,
  type Mensaje,
} from '../../src/dominio/mensaje';
import {
  CircuitoAbiertoError,
  EnviadorResiliente,
  type PoliticaProveedor,
} from '../../src/enviador';
import { CorreoHttp, ProveedorSimulado, WhatsAppCloudApi } from '../../src/proveedores/proveedores';
import {
  CacheIdempotencia,
  conReintentos,
  conTimeout,
  LimitadorTasa,
  LimiteTasaError,
} from '../../src/resiliencia/politicas';

const POLITICA: PoliticaProveedor = {
  timeoutMs: 100,
  reintento: { intentos: 3, esperaBaseMs: 1, esperaMaximaMs: 5 },
  interruptor: { umbralErrorPorcentaje: 50, volumenMinimo: 3, esperaReaperturaMs: 60000 },
  tasa: { capacidad: 100, porSegundo: 100 },
};

let n = 0;
function mensaje(canal: Mensaje['canal'] = 'whatsapp'): Mensaje {
  n++;
  return {
    canal,
    destinatario: '+51999',
    plantilla: 'pago_confirmado',
    datos: {},
    idempotencyKey: `k${n}`,
  };
}

function enviadorCon(whatsapp: ProveedorSimulado, politica = POLITICA) {
  return new EnviadorResiliente({ whatsapp, correo: new ProveedorSimulado('correo') }, politica);
}

describe('políticas', () => {
  it('conReintentos reintenta fallas transitorias y luego tiene éxito', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('a'))
      .mockRejectedValueOnce(new Error('b'))
      .mockResolvedValue('ok');
    const alReintentar = vi.fn();
    expect(
      await conReintentos(fn, { intentos: 3, esperaBaseMs: 1, esperaMaximaMs: 2, alReintentar }),
    ).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(alReintentar).toHaveBeenCalledTimes(2);
  });

  it('conReintentos no reintenta un rechazo definitivo', async () => {
    const fn = vi.fn().mockRejectedValue(new ErrorProveedor('400', false, 400));
    await expect(
      conReintentos(fn, { intentos: 3, esperaBaseMs: 1, esperaMaximaMs: 1 }),
    ).rejects.toThrow('400');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('conTimeout corta una llamada lenta', async () => {
    await expect(conTimeout(new Promise(() => undefined), 10)).rejects.toThrow('Sin respuesta');
    expect(await conTimeout(Promise.resolve(1), 10)).toBe(1);
  });

  it('LimitadorTasa agota las fichas y las recarga con el tiempo', () => {
    let t = 0;
    const limitador = new LimitadorTasa(2, 1, () => t);
    limitador.tomar();
    limitador.tomar();
    expect(() => limitador.tomar()).toThrow(LimiteTasaError);
    t = 1000;
    expect(() => limitador.tomar()).not.toThrow();
  });

  it('CacheIdempotencia expira y respeta el máximo', () => {
    let t = 0;
    const cache = new CacheIdempotencia<number>(10, 2, () => t);
    cache.guardar('a', 1);
    cache.guardar('b', 2);
    cache.guardar('c', 3);
    expect(cache.obtener('a')).toBeUndefined();
    expect(cache.obtener('c')).toBe(3);
    t = 100;
    expect(cache.obtener('c')).toBeUndefined();
  });

  it('validarMensaje rechaza mensajes incompletos', () => {
    expect(() => validarMensaje({ canal: 'sms' })).toThrow(MensajeInvalidoError);
    expect(() => validarMensaje({ canal: 'correo', destinatario: 'a' })).toThrow(
      MensajeInvalidoError,
    );
    expect(validarMensaje({ ...mensaje(), datos: undefined }).datos).toEqual({});
  });
});

describe('EnviadorResiliente', () => {
  it('envía y no duplica un mensaje con la misma clave de idempotencia', async () => {
    const whatsapp = new ProveedorSimulado('wa');
    const enviador = enviadorCon(whatsapp);
    const m = mensaje();
    const r1 = await enviador.enviar(m);
    const r2 = await enviador.enviar(m);
    expect(r2).toEqual(r1);
    expect(whatsapp.enviados).toHaveLength(1);
    enviador.cerrar();
  });

  it('comparte un solo envío entre dos solicitudes simultáneas', async () => {
    const wa = new ProveedorSimulado('wa', 0, 10);
    const enviador = enviadorCon(wa);
    const m = mensaje();
    try {
      const [a, b] = await Promise.all([enviador.enviar(m), enviador.enviar(m)]);
      expect(a).toEqual(b);
      expect(wa.enviados).toHaveLength(1);
    } finally {
      enviador.cerrar();
    }
  });

  it('reintenta una falla intermitente del proveedor', async () => {
    let llamadas = 0;
    const whatsapp = new ProveedorSimulado('wa', 50, 0, () => (llamadas++ < 2 ? 0 : 0.99));
    const enviador = enviadorCon(whatsapp);
    expect((await enviador.enviar(mensaje())).estado).toBe('enviado');
    expect(llamadas).toBe(3);
    enviador.cerrar();
  });

  it('abre el interruptor del proveedor tras fallas repetidas y aísla al otro canal', async () => {
    const enviador = enviadorCon(new ProveedorSimulado('wa', 100));
    for (let i = 0; i < 3; i++) {
      await expect(enviador.enviar(mensaje())).rejects.toBeInstanceOf(Error);
    }
    await expect(enviador.enviar(mensaje())).rejects.toBeInstanceOf(CircuitoAbiertoError);
    expect(enviador.estado()).toEqual({ whatsapp: 'abierto', correo: 'cerrado' });
    expect((await enviador.enviar(mensaje('correo'))).estado).toBe('enviado');
    enviador.cerrar();
  });

  it('aplica el límite de tasa por proveedor', async () => {
    const enviador = enviadorCon(new ProveedorSimulado('wa'), {
      ...POLITICA,
      tasa: { capacidad: 1, porSegundo: 0.001 },
    });
    await enviador.enviar(mensaje());
    await expect(enviador.enviar(mensaje())).rejects.toBeInstanceOf(LimiteTasaError);
    enviador.cerrar();
  });
});

describe('proveedores reales (HTTP)', () => {
  const m = { ...mensaje(), datos: { pedidoId: 'P1' } };

  it('WhatsAppCloudApi envía la plantilla con token y clasifica errores', async () => {
    const f = vi.fn(
      async (_u: string, _i: RequestInit) =>
        new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] })),
    );
    const wa = new WhatsAppCloudApi('https://graph.example/v20.0/123', 'tok', 'es', f as never);
    expect(await wa.enviar(m)).toEqual({ proveedorMensajeId: 'wamid.1' });
    const init = f.mock.calls[0][1];
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body)).template.name).toBe('pago_confirmado');
    const rechaza = new WhatsAppCloudApi(
      'u',
      't',
      'es',
      (async () => new Response('x', { status: 400 })) as never,
    );
    await expect(rechaza.enviar(m)).rejects.toMatchObject({ reintentable: false });
    const caido = new WhatsAppCloudApi(
      'u',
      't',
      'es',
      (async () => new Response('x', { status: 503 })) as never,
    );
    await expect(caido.enviar(m)).rejects.toMatchObject({ reintentable: true });
  });

  it('CorreoHttp envía al relé de correo', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ messageId: 'ses-1' })));
    const correo = new CorreoHttp('https://relay', 'tok', 'no-reply@qhatu.pe', f as never);
    expect(await correo.enviar({ ...m, canal: 'correo' })).toEqual({ proveedorMensajeId: 'ses-1' });
  });
});

describe('configuración', () => {
  it('usa proveedores simulados por defecto y exige credenciales en modo real', () => {
    const p = crearProveedores({});
    expect(p.whatsapp.nombre).toBe('whatsapp-simulado');
    expect(() => crearProveedores({ WHATSAPP_MODO: 'real' })).toThrow('WHATSAPP_API_URL');
    expect(
      crearProveedores({ CORREO_MODO: 'real', CORREO_API_URL: 'u', CORREO_TOKEN: 't' }).correo
        .nombre,
    ).toBe('correo-ses');
    expect(leerPolitica({ REINTENTOS: '5' }).reintento.intentos).toBe(5);
  });
});
