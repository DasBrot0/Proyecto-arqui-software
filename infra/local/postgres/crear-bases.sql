-- Se ejecuta una sola vez al crear el volumen de PostgreSQL (solo desarrollo local).
-- Una base lógica por módulo; ningún módulo lee la base de otro.
CREATE DATABASE pedidos;
CREATE DATABASE vendedores;
CREATE DATABASE catalogo;
CREATE DATABASE logistica;
CREATE DATABASE pagos;
