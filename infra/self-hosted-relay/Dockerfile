FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src

ENV HOST=0.0.0.0
ENV PORT=8787
ENV DB_PATH=/data/relay.sqlite

VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "src/server.mjs"]
