# Imagen multi-etapa: compila con tsc y deja solo dist y dependencias de producción
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json ./
RUN npm install
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Migraciones SQL que se aplican al arrancar; los contratos se montan en CONTRATOS_DIR
COPY migraciones ./migraciones
EXPOSE 3000
USER node
CMD ["node","dist/index.js"]
