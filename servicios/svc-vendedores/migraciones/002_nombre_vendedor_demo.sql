-- Repara el nombre del vendedor demo (dueño de los productos semilla y del panel «Subpedidos
-- nuevos») cuando quedó con caracteres dañados: un registro hecho desde una consola de Windows sin
-- UTF-8 guardó «Artesan�as Puno» (U+FFFD en lugar de «í»). Se usa el nombre de
-- infra/local/demo/sembrar-demo.mjs. Solo toca esa fila y solo si tiene U+FFFD: en una base limpia
-- o ya correcta no cambia nada.
UPDATE vendedor
   SET nombre = 'Mercado Andino'
 WHERE id = '44444444-4444-4444-8444-444444444444'
   AND strpos(nombre, chr(65533)) > 0;
