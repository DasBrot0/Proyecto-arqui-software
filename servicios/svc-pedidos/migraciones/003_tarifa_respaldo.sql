-- por distrito porque Logística no respondió a tiempo. Permite auditar el costo asumido por Qhatu.
ALTER TABLE subpedido ADD COLUMN IF NOT EXISTS tarifa_respaldo BOOLEAN NOT NULL DEFAULT false;
