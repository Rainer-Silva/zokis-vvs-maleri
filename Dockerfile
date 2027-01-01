FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js invoice.js index.html styles.css app.js ./
COPY assets/ ./assets/
COPY admin/ ./admin/
ENV PORT=80
EXPOSE 80
CMD ["node", "server.js"]
