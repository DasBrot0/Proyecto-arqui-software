// Herramienta de exposición local. Ejecutar en el host con Node; escucha solo en loopback.
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID, timingSafeEqual } = require('node:crypto');
const amqp = require('amqplib');
const Ajv = require('ajv/dist/2020');
const formats = require('ajv-formats');
const ejecutar = promisify(execFile);
const RAIZ = path.resolve(__dirname, '../../..');
const PUERTO = Number(process.env.EXPOSICION_PUERTO || 8090);
const USUARIO = '99999999-9999-4999-8999-999999999999';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const token = randomUUID();
const env = { ...process.env, POSTGRES_PUERTO: process.env.POSTGRES_PUERTO || '15432' };
const pausa = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let trabajo = { estado: 'listo', mensaje: 'Elige un escenario' };
let ocupado = false;
let campana = null;
let medicion = null;
let lineaBase = null;
const ajv = new Ajv({ strict: false, allErrors: true });
formats(ajv);
const validarSubpedido = ajv.compile(
  JSON.parse(fs.readFileSync(path.join(RAIZ, 'contratos/eventos/SubpedidoCreado.v1.json'), 'utf8')),
);

async function docker(args, timeout = 120000) {
  const r = await ejecutar(
    'docker',
    ['compose', '-f', 'docker-compose.yml', '-f', 'infra/local/exposicion/replicas.yml', ...args],
    { cwd: RAIZ, env, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
  );
  return r.stdout.trim();
}
async function sql(base, consulta) {
  const salida = await docker([
    'exec',
    '-T',
    'postgres',
    'psql',
    '-X',
    '-U',
    'qhatu',
    '-d',
    base,
    '-v',
    'ON_ERROR_STOP=1',
    '-Atc',
    /^(UPDATE|INSERT)\b/.test(consulta.trim())
      ? 'WITH f AS (' + consulta + ") SELECT COALESCE(json_agg(f),'[]'::json) FROM f"
      : "SELECT COALESCE(json_agg(f),'[]'::json) FROM (" + consulta + ') f',
  ]);
  return JSON.parse(salida);
}
function id(valor) {
  if (!UUID.test(valor || '')) throw new Error('Selecciona un identificador UUID válido');
  return valor;
}
async function api(ruta, { method = 'GET', body, usuario = USUARIO, clave = randomUUID() } = {}) {
  const inicio = performance.now();
  const res = await fetch('http://127.0.0.1:8080' + ruta, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Usuario-Id': usuario,
      'Idempotency-Key': clave,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  return {
    http: res.status,
    ms: Math.round(performance.now() - inicio),
    datos: await res.json().catch(() => null),
  };
}
async function comprobarSimulados() {
  const modo = await docker([
    'exec',
    '-T',
    'notificaciones-ambassador',
    'node',
    '-e',
    "console.log([process.env.CORREO_MODO,process.env.WHATSAPP_MODO].join(','))",
  ]);
  if (modo !== 'simulado,simulado') throw new Error('La exposición requiere proveedores simulados');
}
async function publicar(eventos, cola) {
  const conexion = await amqp.connect(
    process.env.RABBITMQ_URL || 'amqp://qhatu:qhatu@127.0.0.1:5672',
  );
  try {
    const c = await conexion.createConfirmChannel();
    for (const e of eventos) {
      const opciones = { persistent: true, contentType: 'application/json', messageId: e.eventId };
      if (cola) c.sendToQueue(cola, Buffer.from(JSON.stringify(e)), opciones);
      else
        c.publish(
          'qhatu.eventos',
          e.tipo + '.v' + e.version,
          Buffer.from(JSON.stringify(e)),
          opciones,
        );
    }
    await c.waitForConfirms();
  } finally {
    await conexion.close();
  }
}
async function comprar(producto, precio) {
  await comprobarSimulados();
  return api('/v1/pedidos', {
    method: 'POST',
    body: {
      direccionEntrega: { distrito: 'Miraflores', direccion: 'Dirección de demostración' },
      contacto: { correo: 'demo@example.invalid' },
      items: [
        { productoId: id(producto), cantidad: 1, ...(precio === undefined ? {} : { precio }) },
      ],
    },
  });
}
async function evidencia(pedidoId) {
  const p = id(pedidoId);
  const [pedido, historial, outbox, notificaciones, logistica] = await Promise.all([
    api('/v1/pedidos/' + p),
    sql(
      'pedidos',
      "SELECT entidad,entidad_id,estado_origen,estado_destino,motivo,creado_en FROM historial_estado WHERE entidad_id='" +
        p +
        "' OR entidad_id IN (SELECT id FROM subpedido WHERE pedido_id='" +
        p +
        "') ORDER BY id",
    ),
    sql(
      'pedidos',
      "SELECT event_id,tipo,version,contenido,publicado_en FROM outbox WHERE contenido->'datos'->>'pedidoId'='" +
        p +
        "' ORDER BY id",
    ),
    sql(
      'pedidos',
      "SELECT event_id,tipo,canal,estado,intentos,actualizado_en FROM notificaciones.envio WHERE pedido_id='" +
        p +
        "' ORDER BY id",
    ),
    sql(
      'logistica',
      "SELECT id,subpedido_id,pedido_id,estado FROM envio WHERE pedido_id='" + p + "'",
    ),
  ]);
  const idsEventos = outbox
    .filter((e) => e.tipo === 'SubpedidoCreado' && UUID.test(e.event_id))
    .map((e) => "'" + e.event_id + "'")
    .join(',');
  const recibidos = idsEventos
    ? await sql(
        'logistica',
        'SELECT event_id,procesado_en FROM evento_procesado WHERE event_id IN (' + idsEventos + ')',
      )
    : [];
  const contratos = outbox
    .filter((e) => e.tipo === 'SubpedidoCreado')
    .map((e) => ({
      eventId: e.event_id,
      subpedidoId: e.contenido.datos.subpedidoId,
      contrato: 'SubpedidoCreado.v1',
      valido: validarSubpedido(e.contenido),
      errores: validarSubpedido.errors,
      campos: Object.keys(e.contenido.datos),
      publicadoEn: e.publicado_en,
      procesadoEnLogistica: recibidos.find((r) => r.event_id === e.event_id)?.procesado_en || null,
      recepcionMs: recibidos.some((r) => r.event_id === e.event_id)
        ? new Date(recibidos.find((r) => r.event_id === e.event_id).procesado_en).getTime() -
          new Date(e.contenido.ocurridoEn).getTime()
        : null,
      recibidoPorLogistica: logistica.some((l) => l.subpedido_id === e.contenido.datos.subpedidoId),
    }));
  const pagos = await sql(
    'pagos',
    "SELECT contenido FROM outbox WHERE tipo='PagoConfirmado' AND contenido->'datos'->>'pedidoId'='" +
      p +
      "' ORDER BY id LIMIT 1",
  );
  const confirmacion = historial.find(
    (h) => h.entidad === 'pedido' && h.estado_destino === 'pagado',
  );
  const confirmacionMs =
    confirmacion && pagos.length
      ? new Date(confirmacion.creado_en).getTime() -
        new Date(pagos[0].contenido.ocurridoEn).getTime()
      : null;
  return { pedido: pedido.datos, historial, notificaciones, contratos, logistica, confirmacionMs };
}
async function estado(pedido) {
  const [productos, pedidos, canales, transiciones] = await Promise.all([
    api('/v1/busqueda'),
    sql(
      'pedidos',
      "SELECT id,estado,total_centimos,creado_en FROM pedido WHERE comprador_id='" +
        USUARIO +
        "' ORDER BY creado_en DESC LIMIT 15",
    ),
    sql(
      'pedidos',
      "SELECT c.codigo,c.campo_destino,c.activo,COALESCE(p.activo,true) AS preferencia FROM notificaciones.canal c LEFT JOIN notificaciones.preferencia_canal p ON p.canal=c.codigo AND p.usuario_id='" +
        USUARIO +
        "' ORDER BY c.codigo",
    ),
    sql(
      'pedidos',
      'SELECT entidad,estado_origen,estado_destino,evento FROM transicion_estado ORDER BY entidad,estado_origen,estado_destino',
    ),
  ]);
  let colas = [];
  try {
    const respuesta = await fetch('http://127.0.0.1:15672/api/queues', {
      headers: { Authorization: 'Basic ' + Buffer.from('qhatu:qhatu').toString('base64') },
      signal: AbortSignal.timeout(2000),
    });
    if (respuesta.ok)
      colas = (await respuesta.json())
        .filter((q) => q.name.startsWith('notificaciones.'))
        .map((q) => ({
          cola: q.name,
          pendientes: q.messages_ready,
          sinConfirmar: q.messages_unacknowledged,
        }));
  } catch {}
  let progresoCampana = null;
  if (campana)
    progresoCampana = {
      ...campana,
      envios: await sql(
        'pedidos',
        "SELECT estado,count(*)::int AS cantidad FROM notificaciones.envio WHERE correlation_id='" +
          campana.id +
          "' GROUP BY estado",
      ),
    };
  return {
    trabajo,
    productos: productos.datos,
    pedidos,
    canales,
    transiciones,
    colas,
    campana: progresoCampana,
    medicion,
    evidencia: pedido && UUID.test(pedido) ? await evidencia(pedido) : null,
  };
}
async function suite(escenario) {
  const argumentos =
    escenario === '10'
      ? [
          'run',
          '--root',
          'servicios/svc-pedidos',
          'test/escenarios/esc-ped-10',
          '--reporter=verbose',
        ]
      : ['run', '--root', 'servicios/svc-notificaciones', 'test/unit', '--reporter=verbose'];
  const r = await ejecutar(
    process.execPath,
    [path.join(RAIZ, 'node_modules/vitest/vitest.mjs'), ...argumentos],
    { cwd: RAIZ, env, timeout: 120000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
  );
  return {
    salida: r.stdout.slice(-16000),
    alcance: 'Pruebas automatizadas del dominio y adaptadores',
  };
}
async function ambassadorsActivos() {
  const activos = (await docker(['ps', '--services', '--status', 'running'])).split(/\s+/);
  return [
    'notificaciones-ambassador',
    ...['ambassador-2', 'ambassador-3'].filter((s) => activos.includes(s)),
  ];
}
const acciones = {
  replicas: async () => {
    await comprobarSimulados();
    await docker([
      '--profile',
      'exposicion',
      'up',
      '-d',
      '--wait',
      'notificaciones-2',
      'notificaciones-3',
      'ambassador-2',
      'ambassador-3',
    ]);
    return {
      tareas: 3,
      limiteCampanaPorTarea: 80,
      capacidadConfigurada: 240,
      alcance: 'Capacidad local configurada; comprobar entregas realmente registradas.',
    };
  },
  compra: async (b) => comprar(b.producto),
  precio: async (b) => {
    const antes = await sql('pedidos', 'SELECT count(*)::int AS cantidad FROM pedido');
    const resultado = await comprar(b.producto, '0.01');
    const despues = await sql('pedidos', 'SELECT count(*)::int AS cantidad FROM pedido');
    return { ...resultado, pedidosAntes: antes[0].cantidad, pedidosDespues: despues[0].cantidad };
  },
  ajeno: async (b) =>
    api('/v1/pedidos/' + id(b.pedido), { usuario: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
  logisticaCaida: async () => {
    await docker(['stop', 'svc-logistica']);
    return { logistica: 'detenida', paso: 'Compra y observa tarifaRespaldo en Mis pedidos' };
  },
  logisticaRecuperar: async () => {
    await docker(['start', 'svc-logistica']);
    return { logistica: 'iniciando' };
  },
  proveedorCaido: async () => {
    await comprobarSimulados();
    const anterior = env.AMBASSADOR_PORCENTAJE_FALLAS;
    env.AMBASSADOR_PORCENTAJE_FALLAS = '100';
    try {
      await docker(['up', '-d', ...(await ambassadorsActivos())]);
    } finally {
      env.AMBASSADOR_PORCENTAJE_FALLAS = anterior || '0';
    }
    return {
      proveedor: 'falla simulada 100%',
      paso: 'Compra y observa FALLIDO. Luego pulsa Recuperar proveedor.',
    };
  },
  proveedorRecuperar: async () => {
    env.AMBASSADOR_PORCENTAJE_FALLAS = '0';
    await docker(['up', '-d', ...(await ambassadorsActivos())]);
    return {
      proveedor: 'recuperado',
      paso: 'La cola conserva el evento. Espera el siguiente reintento (30 s a 5 min).',
    };
  },
  circuito: async () => {
    await comprobarSimulados();
    const codigo = `
(async () => {
  const urlMensajes = 'http://localhost:9100/v1/mensajes';
  const urlSalud = 'http://localhost:9100/salud';
  const destinatario = 'demo@example.invalid';
  const resultados = [];

  for (let i = 0; i < 7; i++) {
    const mensaje = {
      canal: 'correo',
      destinatario,
      plantilla: 'pago_confirmado',
      datos: {},
      idempotencyKey: 'expo-' + Date.now() + i,
    };
    const r = await fetch(urlMensajes, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(mensaje),
    });
    resultados.push({ http: r.status, respuesta: await r.json() });
  }

  const salud = await (await fetch(urlSalud)).json();
  console.log(JSON.stringify({ resultados, salud }));
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
`;
    return JSON.parse(await docker(['exec', '-T', 'svc-notificaciones', 'node', '-e', codigo]));
  },
  duplicado: async (b) => {
    const p = id(b.pedido);
    const filas = await sql(
      'pagos',
      "SELECT contenido FROM outbox WHERE tipo='PagoConfirmado' AND contenido->'datos'->>'pedidoId'='" +
        p +
        "' ORDER BY id DESC LIMIT 1",
    );
    if (!filas.length) throw new Error('El pedido aún no tiene PagoConfirmado');
    const antes = await evidencia(p);
    await publicar([filas[0].contenido, filas[0].contenido]);
    await pausa(1500);
    const despues = await evidencia(p);
    const cuentas = (e) => ({
      confirmaciones: e.historial.filter(
        (h) => h.entidad === 'pedido' && h.estado_destino === 'pagado',
      ).length,
      subpedidosPublicados: e.contratos.length,
      notificaciones: e.notificaciones.filter((n) => n.estado === 'ENVIADO').length,
    });
    return {
      eventId: filas[0].contenido.eventId,
      antes: cuentas(antes),
      despues: cuentas(despues),
      evidencia: despues,
    };
  },
  canalesActivar: async () => {
    await comprobarSimulados();
    await sql(
      'pedidos',
      "UPDATE notificaciones.canal SET activo=true WHERE codigo='push' RETURNING codigo,activo",
    );
    return {
      push: 'simulado activo',
      paso: 'Compra de nuevo. Los mismos eventos producen correo y push sin modificar Pagos ni Pedidos.',
    };
  },
  preferencia: async (b) => {
    const activo = b.activo !== false;
    return sql(
      'pedidos',
      "INSERT INTO notificaciones.preferencia_canal(usuario_id,canal,activo) VALUES ('" +
        USUARIO +
        "','correo'," +
        activo +
        ') ON CONFLICT(usuario_id,canal) DO UPDATE SET activo=EXCLUDED.activo RETURNING canal,activo',
    );
  },
  canalesDesactivar: async () =>
    sql(
      'pedidos',
      "UPDATE notificaciones.canal SET activo=false WHERE codigo='push' RETURNING codigo,activo",
    ),
  campana: async (b) => {
    await comprobarSimulados();
    const cantidad = b.completa ? 50000 : 1000;
    const grupo = randomUUID();
    const inicio = Date.now();
    campana = { id: grupo, cantidad, inicio: new Date(inicio).toISOString() };
    const conexion = await amqp.connect(
      process.env.RABBITMQ_URL || 'amqp://qhatu:qhatu@127.0.0.1:5672',
    );
    try {
      const c = await conexion.createConfirmChannel();
      for (let i = 0; i < cantidad; i++) {
        const e = {
          tipo: 'CampanaSolicitada',
          version: 1,
          productor: 'campanas',
          eventId: randomUUID(),
          ocurridoEn: new Date().toISOString(),
          correlationId: grupo,
          datos: {
            canal: 'correo',
            destinatario: 'demo@example.invalid',
            plantilla: 'campana_demo',
            variables: { campana: grupo },
          },
        };
        const libre = c.sendToQueue('notificaciones.campana', Buffer.from(JSON.stringify(e)), {
          persistent: true,
          contentType: 'application/json',
        });
        if (!libre) await new Promise((resolve) => c.once('drain', resolve));
        if (i % 500 === 499) await c.waitForConfirms();
      }
      await c.waitForConfirms();
    } finally {
      await conexion.close();
    }
    return {
      ...campana,
      publicacionMs: Date.now() - inicio,
      paso: 'Puedes comprar mientras se procesa la campaña y comparar los tiempos.',
    };
  },
  pruebasEstados: () => suite('10'),
  pruebasCanales: () => suite('09'),
  rendimiento: async (b) => {
    await comprobarSimulados();
    const pendientesAntes = campana
      ? (
          await sql(
            'pedidos',
            "SELECT count(*)::int AS n FROM notificaciones.envio WHERE correlation_id='" +
              campana.id +
              "' AND estado='ENVIADO'",
          )
        )[0].n
      : 0;
    const r = await ejecutar(
      process.execPath,
      [path.join(__dirname, 'rendimiento.cjs'), ...(b.completa ? ['--completa'] : [])],
      { cwd: RAIZ, env, timeout: 300000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
    );
    medicion = JSON.parse(r.stdout);
    if (b.base) {
      lineaBase = medicion;
      medicion.tipo = 'línea base';
    } else if (lineaBase && campana) {
      const despues = (
        await sql(
          'pedidos',
          "SELECT count(*)::int AS n FROM notificaciones.envio WHERE correlation_id='" +
            campana.id +
            "' AND estado='ENVIADO'",
        )
      )[0].n;
      const aumento =
        100 * (medicion.p95PreparacionSinCobroMs / lineaBase.p95PreparacionSinCobroMs - 1);
      medicion.comparacion = {
        campana: campana.id,
        entregasDuranteMedicion: despues - pendientesAntes,
        comparable: pendientesAntes < campana.cantidad && despues > pendientesAntes,
        aumentoP95Porcentaje: Math.round(aumento * 100) / 100,
        objetivoMaximoPorcentaje: 10,
      };
    }
    return medicion;
  },
};
const server = http.createServer(async (req, res) => {
  try {
    const origen = 'http://' + req.headers.host;
    if (!['http://127.0.0.1:' + PUERTO, 'http://localhost:' + PUERTO].includes(origen)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, origen);
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace('__TOKEN__', token),
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/trabajo') {
      res
        .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(trabajo));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/estado') {
      const datos = await estado(url.searchParams.get('pedido'));
      res
        .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(datos));
      return;
    }
    const recibido = Buffer.from(String(req.headers['x-exposicion-token'] || ''));
    if (
      req.method !== 'POST' ||
      url.pathname !== '/accion' ||
      recibido.length !== Buffer.byteLength(token) ||
      !timingSafeEqual(recibido, Buffer.from(token)) ||
      (req.headers.origin && req.headers.origin !== origen)
    ) {
      res.writeHead(403).end();
      return;
    }
    let contenido = '';
    for await (const c of req) {
      contenido += c;
      if (contenido.length > 8192) {
        res.writeHead(413).end();
        return;
      }
    }
    const b = JSON.parse(contenido);
    const accion = Object.hasOwn(acciones, b.accion) && acciones[b.accion];
    if (!accion) {
      res.writeHead(400).end('Acción inválida');
      return;
    }
    if (ocupado) {
      res.writeHead(409).end('Ya hay una acción en curso');
      return;
    }
    ocupado = true;
    trabajo = { estado: 'ejecutando', accion: b.accion, inicio: new Date().toISOString() };
    res.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify(trabajo));
    try {
      const resultado = await accion(b);
      trabajo = { estado: 'terminado', accion: b.accion, resultado };
    } catch (error) {
      trabajo = { estado: 'error', accion: b.accion, error: String(error.message).slice(-3000) };
    } finally {
      ocupado = false;
    }
  } catch (error) {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.message }));
  }
});
server.listen(PUERTO, '127.0.0.1', () =>
  console.log('Panel de exposición disponible en http://127.0.0.1:' + PUERTO),
);
