FROM node:22-alpine
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY test ./test
RUN npm run build
ENV HOST=0.0.0.0
EXPOSE 4000
CMD ["node", "dist/src/server.js"]
