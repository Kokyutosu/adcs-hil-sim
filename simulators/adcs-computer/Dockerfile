# Build stage: install dependencies and compile the shared package and the simulator.
FROM node:20-alpine AS build
WORKDIR /app
COPY . .
RUN npm ci
RUN npm run build -w @hil/shared && npm run build -w @hil/adcs-computer
RUN npm prune --omit=dev

# Runtime stage: only compiled code and production dependencies.
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/simulators/adcs-computer/package.json ./simulators/adcs-computer/package.json
COPY --from=build /app/simulators/adcs-computer/dist ./simulators/adcs-computer/dist
CMD ["node", "simulators/adcs-computer/dist/index.js"]
