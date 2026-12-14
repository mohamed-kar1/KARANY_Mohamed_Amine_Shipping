FROM node:24-trixie-slim

WORKDIR /app

COPY package*.json ./

RUN npm ci --omit=dev

COPY . .

ENV HOST=0.0.0.0 \
    PORT=8086 \
    DATA_DIR=/data

EXPOSE 8086

CMD ["node", "backend/services/shipping/index.mjs"]
