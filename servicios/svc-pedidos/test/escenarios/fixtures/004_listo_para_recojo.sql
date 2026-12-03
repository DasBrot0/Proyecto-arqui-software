-- Ejemplo de ESC-PED-10 (no es una migración del servicio): el estado nuevo «listo para recojo»
-- del subpedido se agrega solo con filas de transicion_estado. La prueba
-- test/escenarios/esc-ped-10-transiciones.test.ts lo usa para generar la regresión ampliada.
INSERT INTO transicion_estado (entidad, estado_origen, estado_destino, evento) VALUES
  ('subpedido', 'en_preparacion', 'listo_para_recojo', 'ListoRecojo'),
  ('subpedido', 'listo_para_recojo', 'entregado', 'EntregaConfirmada'),
  ('subpedido', 'listo_para_recojo', 'cancelado', 'Cancelacion')
ON CONFLICT DO NOTHING;
