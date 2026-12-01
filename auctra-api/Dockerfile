# Production image: compiled once at build time, no watchers.
# `tools` keeps dev dependencies for migrations and ops scripts (npm run index:*, sync:*).
# `runtime` is what the API and workers run.

FROM node:22-alpine AS tools
WORKDIR /app
# postinstall runs `prisma generate`; the config must resolve a DATABASE_URL.
ENV DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder?schema=public"
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY contracts ./contracts
COPY scripts ./scripts
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# Generated Prisma client and query engine from the tools stage (same base image).
COPY --from=tools /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=tools /app/dist ./dist
# Read at runtime relative to the working directory.
COPY contracts ./contracts
COPY src/templates ./src/templates
RUN mkdir -p logs && chown node:node logs
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
