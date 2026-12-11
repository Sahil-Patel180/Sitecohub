# Keep the tag in sync with the "playwright" version in package.json.
FROM mcr.microsoft.com/playwright:v1.65.2-noble AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM mcr.microsoft.com/playwright:v1.65.2-noble
ARG WORKER_VERSION=dev
ENV NODE_ENV=production WORKER_VERSION=$WORKER_VERSION
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY inpage ./inpage
COPY package.json ./
USER pwuser
# Azure job overrides args, e.g. ["run", "--mode", "home", "--seed"]
ENTRYPOINT ["node", "dist/main.js"]
CMD ["run", "--mode", "home", "--seed"]
