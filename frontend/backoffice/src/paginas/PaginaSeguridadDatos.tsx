import { useEffect, useState } from 'react';
import { useSondeo } from '../hooks/useSondeo';
import {
  apiVendedores,
  type EstadoVendedor,
  type ResultadoRegistro,
  type SolicitudRegistro,
  type TipoDocumento,
  type VendedorAuditoria,
} from '../servicios/vendedores';
import { Tarjeta } from './PaginaCobros';

const cargarAuditoria = () => apiVendedores.auditoria(50);

// Un DNI (8) o RUC (11) legible: secuencia de dígitos suelta, no los dígitos que aparecen por azar
// dentro del base64 del cifrado o del hex del índice.
const NUMERO_EN_CLARO = /(?<![A-Za-z0-9+/])(?:\d{11}|\d{8})(?![A-Za-z0-9+/=])/;
const legible = (v: VendedorAuditoria) =>
  NUMERO_EN_CLARO.test(v.documentoCifrado) || NUMERO_EN_CLARO.test(v.documentoIndice);

// La etiqueta GCM no coincidió al descifrar (MOTIVO_DOCUMENTO_ALTERADO de svc-vendedores)
const alterado = (v: VendedorAuditoria) =>
  v.estado === 'OBSERVADO' && !!v.motivo?.includes('integridad');

const INSIGNIA: Record<EstadoVendedor, string> = {
  PENDIENTE: 'insignia--procesando',
  VERIFICADO: 'insignia--confirmado',
  OBSERVADO: 'insignia--observado',
  RECHAZADO: '',
  SUSPENDIDO: '',
};

const RESULTADOS: Record<number, string> = {
  202: '✓ aceptado (PENDIENTE)',
  409: '✓ bloqueado: el documento ya está registrado (índice ciego, sin descifrar)',
  400: '✓ rechazado: formato inválido',
};

const PARTES_CIFRADO = ['iv', 'etiqueta GCM', 'datos'];

const digitos = (n: number) =>
  Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const enmascarar = (numero: string) => `****${numero.slice(-4)}`;

const proximoIntento = (v: VendedorAuditoria, ahora: number) => {
  if (v.estado !== 'PENDIENTE' || !v.proximoIntentoEn) return '—';
  const s = Math.ceil((Date.parse(v.proximoIntentoEn) - ahora) / 1000);
  if (s <= 0) return 'en curso…';
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const comandoAlteracion = (id: string) =>
  `docker compose exec -T postgres psql -U qhatu -d vendedores -c "update vendedor set documento_cifrado = split_part(documento_cifrado,'.',1)||'.'||split_part(documento_cifrado,'.',2)||'.AAAAAAAAAAA=', estado='PENDIENTE', proximo_intento_en=now() where id='${id}'"`;

interface Intento {
  id: number;
  hora: Date;
  tipo: TipoDocumento;
  mascara: string;
  status: number;
  error?: string;
}

const FORMULARIO_INICIAL: SolicitudRegistro = {
  nombre: 'Tienda Demo',
  tipoDocumento: 'DNI',
  numeroDocumento: '',
  categoria: 'general',
};

function DocumentoCifrado({ valor }: { valor: string }) {
  const partes = valor.split('.');
  if (partes.length !== 3) return <code className="chip">{valor}</code>;
  return (
    <span className="chips">
      {PARTES_CIFRADO.map((etiqueta, i) => (
        <span key={etiqueta} className="chip">
          <small>{etiqueta}</small>
          <code>{partes[i]}</code>
        </span>
      ))}
    </span>
  );
}

export function PaginaSeguridadDatos() {
  const auditoria = useSondeo(cargarAuditoria);
  const [form, setForm] = useState<SolicitudRegistro>(FORMULARIO_INICIAL);
  // Solo se recuerda el último documento aceptado (para «Repetir»); los intentos van enmascarados
  const [ultimoAceptado, setUltimoAceptado] = useState<SolicitudRegistro | null>(null);
  const [intentos, setIntentos] = useState<Intento[]>([]);
  const [enviando, setEnviando] = useState(false);
  const [resaltado, setResaltado] = useState<string | null>(null);
  const [objetivoId, setObjetivoId] = useState('');
  const [copiado, setCopiado] = useState(false);

  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setAhora(Date.now()), 1_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!resaltado) return;
    const t = setTimeout(() => setResaltado(null), 8_000);
    return () => clearTimeout(t);
  }, [resaltado]);

  const enviar = async (s: SolicitudRegistro) => {
    setForm(s);
    setEnviando(true);
    let r: ResultadoRegistro;
    try {
      r = await apiVendedores.registrar(s);
    } catch {
      r = { status: 0, cuerpo: { error: 'svc-vendedores no respondió' } };
    }
    if (r.status === 202) {
      setUltimoAceptado(s);
      setResaltado(r.cuerpo.id ?? null);
    }
    setIntentos((xs) => [
      {
        id: Date.now(),
        hora: new Date(),
        tipo: s.tipoDocumento,
        mascara: enmascarar(s.numeroDocumento),
        status: r.status,
        error: r.cuerpo.error,
      },
      ...xs.slice(0, 9),
    ]);
    setForm((f) => ({ ...f, numeroDocumento: '' }));
    setEnviando(false);
    auditoria.recargar();
  };

  const conNumero = (tipoDocumento: TipoDocumento, numeroDocumento: string) =>
    enviar({
      nombre: form.nombre || FORMULARIO_INICIAL.nombre,
      categoria: form.categoria || FORMULARIO_INICIAL.categoria,
      tipoDocumento,
      numeroDocumento,
    });

  const items = auditoria.datos?.items ?? [];
  const resumen = auditoria.datos?.resumen;
  const legibles = items.filter(legible).length;
  const alterados = resumen?.alterados ?? 0;
  const objetivo =
    items.find((v) => v.id === objetivoId) ??
    items.find((v) => v.estado === 'VERIFICADO') ??
    items[0];
  const comando = objetivo ? comandoAlteracion(objetivo.id) : '';

  const copiar = async () => {
    await navigator.clipboard.writeText(comando);
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2_000);
  };

  return (
    <section>
      <h2>Seguridad de datos · ESC-VEN-11 (seguridad) y ESC-VEN-05</h2>
      <p className="ayuda">
        El DNI/RUC del vendedor se guarda cifrado con <strong>AES-256-GCM</strong> y, aparte, un{' '}
        <strong>índice ciego</strong> (HMAC) para detectar duplicados sin descifrar. Ninguna
        pantalla ni API devuelve el número: aquí se ve exactamente lo que hay en la tabla{' '}
        <code>vendedor</code>.
      </p>

      <div className="simulador">
        <h3>Registrar vendedor</h3>
        <p className="nota">Simula al vendedor que se registra: cada envío es un usuario nuevo.</p>
        <form
          className="formulario"
          onSubmit={(e) => {
            e.preventDefault();
            enviar(form);
          }}
        >
          <label>
            Nombre
            <input
              required
              value={form.nombre}
              onChange={(e) => setForm({ ...form, nombre: e.target.value })}
            />
          </label>
          <label>
            Tipo
            <select
              value={form.tipoDocumento}
              onChange={(e) => setForm({ ...form, tipoDocumento: e.target.value as TipoDocumento })}
            >
              <option value="DNI">DNI</option>
              <option value="RUC">RUC</option>
            </select>
          </label>
          <label>
            Número
            <input
              required
              inputMode="numeric"
              autoComplete="off"
              value={form.numeroDocumento}
              onChange={(e) => setForm({ ...form, numeroDocumento: e.target.value })}
            />
          </label>
          <label>
            Categoría
            <input
              required
              value={form.categoria}
              onChange={(e) => setForm({ ...form, categoria: e.target.value })}
            />
          </label>
          <button type="submit" disabled={enviando}>
            Registrar
          </button>
        </form>

        <div className="botones">
          <button
            disabled={enviando}
            onClick={() => conNumero('DNI', digitos(7) + Math.floor(Math.random() * 9))}
            title="DNI aleatorio de 8 dígitos que no termina en 9. Esperado: 202 y luego VERIFICADO."
          >
            Vendedor válido
          </button>
          <button
            disabled={enviando || !ultimoAceptado}
            onClick={() =>
              ultimoAceptado &&
              conNumero(ultimoAceptado.tipoDocumento, ultimoAceptado.numeroDocumento)
            }
            title="Mismo documento que el último aceptado, con otro usuario. Esperado: 409."
          >
            Repetir el último documento
          </button>
          <button
            disabled={enviando}
            onClick={() => conNumero('DNI', digitos(7) + '9')}
            title="ESC-VEN-05: RENIEC simulado no confirma al titular. Esperado: 202 y luego OBSERVADO."
          >
            Titular inconsistente (termina en 9)
          </button>
          <button
            disabled={enviando}
            onClick={() => conNumero('DNI', digitos(7))}
            title="DNI de 7 dígitos. Esperado: 400."
          >
            Formato inválido
          </button>
        </div>

        <div aria-live="polite">
          {intentos.length > 0 && (
            <>
              <h4>Intentos</h4>
              <table>
                <thead>
                  <tr>
                    <th>Hora</th>
                    <th>Documento</th>
                    <th>Resultado</th>
                  </tr>
                </thead>
                <tbody>
                  {intentos.map((i) => {
                    const esperado = RESULTADOS[i.status];
                    return (
                      <tr key={i.id}>
                        <td>{i.hora.toLocaleTimeString('es-PE')}</td>
                        <td className="mono">
                          {i.tipo} {i.mascara}
                        </td>
                        <td>
                          <span
                            className={`insignia ${esperado ? 'insignia--confirmado' : 'insignia--rechazado'}`}
                          >
                            {i.status} {esperado ?? `✗ ${i.error ?? 'error'}`}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>

      <h3>
        Así está guardado en la base (tabla <code>vendedor</code>)
      </h3>
      <div className="tarjetas">
        <Tarjeta
          valor={legibles}
          etiqueta="DNI/RUC legibles en la base"
          tono={legibles === 0 ? 'ok' : 'mal'}
        />
        <Tarjeta valor={resumen?.porEstado.VERIFICADO ?? 0} etiqueta="Verificados" />
        <Tarjeta valor={resumen?.porEstado.PENDIENTE ?? 0} etiqueta="Pendientes" />
        <Tarjeta
          valor={resumen?.porEstado.OBSERVADO ?? 0}
          etiqueta="Observados"
          tono={resumen?.porEstado.OBSERVADO ? 'aviso' : undefined}
        />
        <Tarjeta
          valor={alterados}
          etiqueta="Alteraciones detectadas"
          tono={alterados > 0 ? 'mal' : undefined}
        />
      </div>
      {auditoria.error && <p className="error">{auditoria.error}</p>}
      {auditoria.datos && items.length === 0 && <p>Aún no hay vendedores registrados.</p>}
      {items.length > 0 && (
        <div className="desplazable">
          <table className="tabla-datos">
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Tipo</th>
                <th>
                  <code>documento_cifrado</code>
                </th>
                <th>
                  <code>documento_indice</code>
                </th>
                <th>Estado</th>
                <th>Intentos</th>
                <th>Próximo intento en</th>
                <th>Motivo</th>
              </tr>
            </thead>
            <tbody>
              {items.map((v) => {
                const fueAlterado = alterado(v);
                const clase = [
                  v.id === resaltado && 'fila--resaltada',
                  fueAlterado && 'fila--alterada',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <tr key={v.id} className={clase || undefined}>
                    <td>{v.nombre}</td>
                    <td>{v.tipoDocumento}</td>
                    <td>
                      <DocumentoCifrado valor={v.documentoCifrado} />
                    </td>
                    <td className="mono" title={v.documentoIndice}>
                      {v.documentoIndice.slice(0, 12)}…
                    </td>
                    <td>
                      <span className={`insignia ${INSIGNIA[v.estado]}`}>{v.estado}</span>
                    </td>
                    <td>{v.intentosVerificacion}</td>
                    <td className="mono">{proximoIntento(v, ahora)}</td>
                    <td title={v.motivo ?? undefined}>
                      {fueAlterado ? (
                        <span className="mal">
                          <span aria-hidden="true">⚠ </span>Alteración detectada al descifrar
                          (etiqueta GCM)
                        </span>
                      ) : (
                        (v.motivo ?? '—')
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="nota">
        El mismo número cifrado dos veces da textos distintos (IV aleatorio), por eso los duplicados
        se detectan con el índice ciego. La clave maestra no está en la base: en AWS vive en Secrets
        Manager.
      </p>

      <div className="simulador">
        <h3>Probar la alteración</h3>
        <p className="nota">
          Se ejecuta en una terminal, desde la carpeta del repositorio, como lo haría un atacante
          con acceso a la base: cambia los datos cifrados y deja el registro para volver a
          verificarse. En unos 5 s la tabla muestra el registro <strong>OBSERVADO</strong> con la
          alerta.
        </p>
        {objetivo ? (
          <>
            <label>
              Vendedor objetivo{' '}
              <select value={objetivo.id} onChange={(e) => setObjetivoId(e.target.value)}>
                {items.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.nombre} · {v.tipoDocumento} · {v.estado} · registrado{' '}
                    {new Date(v.creadoEn).toLocaleTimeString('es-PE')}
                  </option>
                ))}
              </select>
            </label>
            <pre className="comando">{comando}</pre>
            <div className="botones">
              <button onClick={copiar}>Copiar</button>
              <span aria-live="polite" className="ok">
                {copiado ? 'Copiado ✓' : ''}
              </span>
            </div>
          </>
        ) : (
          <p>Registra un vendedor primero.</p>
        )}
      </div>
    </section>
  );
}
