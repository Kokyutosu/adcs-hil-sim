# Build stage: install dependencies, build @hil/shared, then build the backend.
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/backend/package.json ./apps/backend/package.json
RUN npm ci
COPY . .
RUN npm run build -w @hil/shared && npm run build -w @hil/backend
RUN npm prune --omit=dev --workspaces --include-workspace-root

# Runtime stage: minimal image with only production dependencies.
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

# better-sqlite3 has no prebuilt binary for Alpine; install build tools only here.
RUN apk add --no-cache python3 make g++

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/backend/package.json ./apps/backend/package.json
COPY --from=build /app/apps/backend/dist ./apps/backend/dist

# The SQLite file lives on the host-mounted /data volume.
EXPOSE 3000
CMD ["node", "apps/backend/dist/server.js"]