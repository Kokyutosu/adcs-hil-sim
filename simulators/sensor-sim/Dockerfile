# Selects the sensor profile: "stable" (default) or "heavy".
ARG SENSOR_PROFILE=stable

# Build stage: install dependencies and compile the shared package and the simulator.
FROM node:20-alpine AS build
WORKDIR /app
COPY . .
RUN npm ci
RUN npm run build -w @hil/shared && npm run build -w @hil/sensor-sim
RUN npm prune --omit=dev

# Shared runtime filesystem for both sensor profiles.
FROM node:20-alpine AS runtime-base
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/simulators/sensor-sim/package.json ./simulators/sensor-sim/package.json
COPY --from=build /app/simulators/sensor-sim/dist ./simulators/sensor-sim/dist
CMD ["node", "simulators/sensor-sim/dist/index.js"]

# Stable sensor profile: no heavy filter step.
FROM runtime-base AS runtime-stable
ENV HEAVY_FILTER_MS=0

# Heavy sensor profile: 65 ms busy-wait per packet after the timestamp is taken.
FROM runtime-base AS runtime-heavy
ENV HEAVY_FILTER_MS=65

# Final image selected from the SENSOR_PROFILE build argument.
FROM runtime-${SENSOR_PROFILE} AS runtime
