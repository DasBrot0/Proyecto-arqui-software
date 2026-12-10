-- del subpedido se agrega solo con filas de transicion_estado. La prueba
INSERT INTO transicion_estado (entidad, estado_origen, estado_destino, evento) VALUES
  ('subpedido', 'en_preparacion', 'listo_para_recojo', 'ListoRecojo'),
  ('subpedido', 'listo_para_recojo', 'entregado', 'EntregaConfirmada'),
  ('subpedido', 'listo_para_recojo', 'cancelado', 'Cancelacion')
ON CONFLICT DO NOTHING;
