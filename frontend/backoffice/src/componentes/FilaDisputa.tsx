import { useState } from 'react';
import type { Disputa, Resolucion } from '../servicios/disputas';

export function FilaDisputa({
  disputa,
  alResolver,
}: {
  disputa: Disputa;
  alResolver: (resolucion: Resolucion, monto?: string) => Promise<void>;
}) {
  const [resolucion, setResolucion] = useState<Resolucion>('a_favor_comprador');
  const [monto, setMonto] = useState('');
  const [enviando, setEnviando] = useState(false);
  return (
    <tr>
      <td>{disputa.subpedidoId.slice(0, 8)}</td>
      <td>{disputa.motivo}</td>
      <td>{new Date(disputa.abiertaEn).toLocaleString('es-PE')}</td>
      <td>
        <select
          aria-label="Resolución"
          value={resolucion}
          onChange={(e) => setResolucion(e.target.value as Resolucion)}
        >
          <option value="a_favor_comprador">A favor del comprador (reembolso)</option>
          <option value="a_favor_vendedor">A favor del vendedor (liberar)</option>
          <option value="parcial">Parcial</option>
        </select>
        {resolucion === 'parcial' && (
          <input
            aria-label="Monto a reembolsar"
            placeholder="Monto S/"
            value={monto}
            onChange={(e) => setMonto(e.target.value)}
          />
        )}
        <button
          disabled={enviando}
          onClick={async () => {
            setEnviando(true);
            await alResolver(resolucion, resolucion === 'parcial' ? monto : undefined);
            setEnviando(false);
          }}
        >
          Resolver
        </button>
      </td>
    </tr>
  );
}
