// Datos de demo ampliados: vendedores, categorías y productos cargados SOLO por las APIs, para que
// pasen por las mismas reglas que en producción: cifrado del DNI/RUC e índice ciego y verificación
// de identidad (svc-vendedores); moderación, sanitización y outbox ProductoActualizado → svc-busqueda
// (svc-catalogo). Nada se inserta por SQL.
//
// Idempotente: UUID fijos; el registro repetido de un vendedor responde 409 (se toma como hecho); las
// categorías se guardan con PUT por id; los productos cuyo título ya publicó el vendedor se saltan.
//
//   node infra/local/demo/sembrar-demo.mjs          (Node 22+, con docker compose arriba)
//
// Repetirlo después de `docker compose down -v` (borra las bases).
const CATALOGO = process.env.CATALOGO_URL ?? 'http://localhost:3000';
const VENDEDORES = process.env.VENDEDORES_URL ?? 'http://localhost:3006';
const BUSQUEDA = process.env.BUSQUEDA_URL ?? 'http://localhost:3007';
const ADMIN = 'admin-catalogo';

const CAT = {
  artesania: '55555555-5555-4555-8555-555555555555', // semilla
  textiles: '55555555-5555-4555-8555-555555555556', // semilla (hija de Artesanía)
  alimentos: '55555555-5555-4555-8555-555555555557', // semilla
  joyeria: '55555555-5555-4555-8555-555555555558',
  hogar: '55555555-5555-4555-8555-555555555559',
  deportes: '55555555-5555-4555-8555-55555555555a',
  bebidas: '55555555-5555-4555-8555-55555555555b',
};

const CATEGORIAS = [
  { id: CAT.joyeria, nombre: 'Joyería', padreId: null },
  { id: CAT.hogar, nombre: 'Hogar y decoración', padreId: null },
  { id: CAT.deportes, nombre: 'Deportes y aventura', padreId: null },
  { id: CAT.bebidas, nombre: 'Bebidas', padreId: CAT.alimentos },
];

// Ningún documento termina en 9 (el proveedor simulado lo dejaría OBSERVADO) y todos son distintos
// entre sí y del DNI de la demo ESC-VEN-01 (el índice ciego rechaza duplicados con 409).
// Productos: [título, descripción, precio en S/, stock, categoría]. Sin «replica» ni «imitacion»
// (reglas de moderación de la semilla) y con precios que cumplen «hasta 2 decimales» en JS.
// prettier-ignore
const TIENDAS = [
  {
    // Vendedor de los productos semilla (002_datos_demo.sql) y del panel «Subpedidos nuevos»
    id: '44444444-4444-4444-8444-444444444444',
    nombre: 'Mercado Andino', tipoDocumento: 'RUC', numeroDocumento: '20604417852', categoria: 'artesania',
    productos: [],
  },
  {
    id: '4444444a-4444-4444-8444-44444444444a',
    nombre: 'Tejidos Puno', tipoDocumento: 'DNI', numeroDocumento: '41827364', categoria: 'textiles',
    productos: [
      ['Chompa de alpaca baby con trenzas', 'Fibra de alpaca baby, tejida a mano en Puno.', 189, 15, CAT.textiles],
      ['Chalina de alpaca tejida a telar', 'Suave y abrigadora, 180 x 30 cm.', 79.5, 30, CAT.textiles],
      ['Chullo andino multicolor', 'Gorro con orejeras y pompones, lana de oveja.', 45, 25, CAT.textiles],
      ['Poncho de lana de oveja', 'Poncho tradicional con flecos, talla única.', 220, 0, CAT.textiles],
      ['Manta tejida de Taquile', 'Manta de lana con iconografía de la isla de Taquile, 1.5 x 2 m.', 260, 6, CAT.hogar],
      ['Cojín bordado con motivos andinos', 'Funda de 45 x 45 cm con relleno incluido.', 65, 18, CAT.hogar],
    ],
  },
  {
    id: '4444444b-4444-4444-8444-44444444444b',
    nombre: 'Plata de Catacaos', tipoDocumento: 'RUC', numeroDocumento: '10452318276', categoria: 'joyeria',
    productos: [
      ['Aretes de filigrana de plata 950', 'Filigrana hecha a mano por orfebres de Catacaos.', 120, 20, CAT.joyeria],
      ['Collar de plata con piedra de Huamanga', 'Cadena de 45 cm con dije de alabastro tallado.', 185, 8, CAT.joyeria],
      ['Anillo de plata con diseño inca', 'Plata 950 con grabado de chakana, tallas 6 a 9.', 95, 14, CAT.joyeria],
      ['Pulsera de plata tejida', 'Malla de plata tejida a mano, cierre de seguridad.', 140, 0, CAT.joyeria],
      ['Prendedor de plata en forma de colibrí', 'Broche de filigrana con acabado brillante.', 75, 10, CAT.joyeria],
    ],
  },
  {
    id: '4444444c-4444-4444-8444-44444444444c',
    nombre: 'Café de Altura', tipoDocumento: 'RUC', numeroDocumento: '20612345670', categoria: 'alimentos',
    productos: [
      ['Café de especialidad de Chanchamayo 500 g', 'Tostado medio, notas a chocolate y frutos rojos.', 48, 40, CAT.bebidas],
      ['Café orgánico de Cusco en grano 250 g', 'Cultivado sobre los 1,800 m en La Convención.', 32.5, 50, CAT.bebidas],
      ['Infusión de muña y hierba luisa', 'Caja de 20 sobres, hierbas secadas al sol.', 12.5, 3, CAT.bebidas],
      ['Cacao en polvo de Piura 300 g', 'Cacao blanco de Piura, sin azúcar añadida.', 28, 35, CAT.alimentos],
      ['Chocolate 70 % de cacao chuncho', 'Tableta de 80 g elaborada en Cusco.', 18.5, 45, CAT.alimentos],
      ['Quinua roja orgánica de Puno 1 kg', 'Grano entero lavado, listo para cocinar.', 22, 30, CAT.alimentos],
    ],
  },
  {
    id: '4444444d-4444-4444-8444-44444444444d',
    nombre: 'Andes Outdoor', tipoDocumento: 'DNI', numeroDocumento: '72615843', categoria: 'deportes',
    productos: [
      ['Mochila de trekking 45 L', 'Espaldar ventilado y funda para lluvia incluida.', 289, 12, CAT.deportes],
      ['Bastones de trekking plegables (par)', 'Aluminio, regulables de 110 a 135 cm.', 159, 20, CAT.deportes],
      ['Casaca polar para montaña', 'Polar de 300 g, ideal para el Camino Inca.', 199, 9, CAT.deportes],
      ['Termo de acero 1 L', 'Mantiene el calor 24 horas.', 89.9, 25, CAT.deportes],
      ['Carpa para dos personas', 'Doble techo, resiste viento y lluvia de altura.', 459, 4, CAT.deportes],
      ['Guantes térmicos de alpaca', 'Forro de alpaca y palma antideslizante.', 59.9, 16, CAT.deportes],
    ],
  },
];

async function llamar(metodo, url, { usuario, rol, cuerpo } = {}) {
  const res = await fetch(url, {
    method: metodo,
    headers: {
      'content-type': 'application/json',
      ...(usuario && { 'X-Usuario-Id': usuario }),
      ...(rol && { 'X-Rol': rol }),
    },
    body: cuerpo && JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(15_000),
  });
  return { estado: res.status, datos: await res.json().catch(() => ({})) };
}

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));
const detalle = (r) => `error ${r.estado} ${r.datos.error ?? ''}`.trim();
let errores = 0;

// 1. Salud
for (const base of [CATALOGO, VENDEDORES, BUSQUEDA]) {
  try {
    const r = await fetch(`${base}/salud`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) {
    console.error(
      `${base}/salud no responde (${e.message}). Levanta el stack: docker compose up -d`,
    );
    process.exit(1);
  }
}

// 2. Vendedores: 202 = registrado (PENDIENTE); 409 = ya estaba registrado
console.log('Vendedores');
const accion = new Map();
for (const t of TIENDAS) {
  const { nombre, tipoDocumento, numeroDocumento, categoria } = t;
  const r = await llamar('POST', `${VENDEDORES}/v1/vendedores`, {
    usuario: t.id,
    cuerpo: { nombre, tipoDocumento, numeroDocumento, categoria },
  });
  accion.set(t.id, r.estado === 202 ? 'registrado' : r.estado === 409 ? 'ya existía' : detalle(r));
}

// La verificación de identidad corre en segundo plano cada 5 s (ESC-VEN-01): se espera hasta 30 s
const estado = new Map();
const limite = Date.now() + 30_000;
for (;;) {
  for (const t of TIENDAS) {
    if (estado.has(t.id) && estado.get(t.id) !== 'PENDIENTE') continue;
    const r = await llamar('GET', `${VENDEDORES}/v1/vendedores/yo`, { usuario: t.id });
    estado.set(t.id, r.estado === 200 ? r.datos.estado : detalle(r));
  }
  if (![...estado.values()].includes('PENDIENTE') || Date.now() > limite) break;
  await esperar(2000);
}
for (const t of TIENDAS) {
  if (estado.get(t.id) !== 'VERIFICADO') errores++;
  console.log(`  ${t.nombre.padEnd(20)} ${accion.get(t.id).padEnd(11)} → ${estado.get(t.id)}`);
}
if ([...estado.values()].includes('PENDIENTE')) {
  console.log(
    '  Aviso: siguen PENDIENTE. Revisa que PROVEEDOR_IDENTIDAD_FALLAS sea 0:\n' +
      '  PROVEEDOR_IDENTIDAD_FALLAS=0 docker compose up -d svc-vendedores  y vuelve a ejecutar.',
  );
}

// 3. Categorías (PUT con id fijo: crea o actualiza)
console.log('\nCategorías');
const arbol = await llamar('GET', `${CATALOGO}/v1/categorias`);
const existentes = new Set();
const recorrer = (nodos) => nodos.forEach((n) => (existentes.add(n.id), recorrer(n.hijas ?? [])));
recorrer(arbol.datos.categorias ?? []);
for (const c of CATEGORIAS) {
  const r = await llamar('PUT', `${CATALOGO}/v1/categorias/${c.id}`, {
    rol: ADMIN,
    cuerpo: { nombre: c.nombre, padreId: c.padreId },
  });
  if (r.estado !== 200) errores++;
  const texto = r.estado !== 200 ? detalle(r) : existentes.has(c.id) ? 'ya existía' : 'creada';
  console.log(`  ${c.nombre.padEnd(20)} ${texto}`);
}

// 4. Productos (solo de vendedores VERIFICADO: RF-VEN-04)
console.log('\nProductos');
let creados = 0;
let repetidos = 0;
for (const t of TIENDAS.filter((t) => t.productos.length)) {
  if (estado.get(t.id) !== 'VERIFICADO') {
    console.log(`  ${t.nombre}: se omiten sus productos (el vendedor no está VERIFICADO)`);
    continue;
  }
  const mios = await llamar('GET', `${CATALOGO}/v1/vendedor/productos`, { usuario: t.id });
  if (mios.estado !== 200) {
    // Sin la lista no se puede saber qué ya existe: no se publica nada para no duplicar
    errores++;
    console.log(`  ${t.nombre}: no se pudo leer sus publicaciones (${detalle(mios)})`);
    continue;
  }
  const titulos = new Set(mios.datos.items.map((p) => p.titulo));
  for (const [titulo, descripcion, precio, stock, categoriaId] of t.productos) {
    if (titulos.has(titulo)) {
      repetidos++;
      console.log(`  ya existía  ${t.nombre} · ${titulo}`);
      continue;
    }
    const r = await llamar('POST', `${CATALOGO}/v1/productos`, {
      usuario: t.id,
      cuerpo: { titulo, descripcion: `<p>${descripcion}</p>`, precio, stock, categoriaId },
    });
    if (r.estado === 201) {
      creados++;
      const revision =
        r.datos.estadoModeracion === 'publicado' ? '' : ` (${r.datos.estadoModeracion})`;
      console.log(`  creado      ${t.nombre} · ${titulo}${revision}`);
    } else {
      errores++;
      console.log(`  ${detalle(r)} · ${t.nombre} · ${titulo}`);
    }
  }
}

// 5. Reconstruir el índice: incluye los productos semilla, insertados por SQL sin evento
const indice = await llamar('POST', `${BUSQUEDA}/v1/interno/reconstruccion`, { rol: ADMIN });
if (indice.estado !== 200) errores++;
// El índice nuevo se vuelve buscable en el siguiente refresco de OpenSearch (~1 s)
await esperar(2000);
console.log(
  `\nResumen: ${creados} productos creados, ${repetidos} ya existían, ${errores} errores; ` +
    (indice.estado === 200
      ? `${indice.datos.indexados} productos indexados en búsqueda.`
      : `reconstrucción del índice: ${detalle(indice)}.`),
);
process.exit(errores ? 1 : 0);
