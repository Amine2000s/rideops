# IMPROVED Dockerfile: multi-stage, small base, no build tools in the final image, non-root.

# ---------- Stage 1: "build" — has TypeScript, compiles the code, then is thrown away ----------
FROM node:22.11.0-alpine AS build
WORKDIR /app

# Copy only the dependency list first: this layer is cached
# and npm ci only re-runs when package*.json changes, not on every code change
COPY package.json package-lock.json ./

# Clean, exact install from the lock file (all deps, TypeScript included)
RUN npm ci

# Now copy the source and compile it
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---------- Stage 2: "runtime" — only what is needed to run ----------
FROM node:22.11.0-alpine AS runtime
WORKDIR /app

# Tell Node libraries this is production
ENV NODE_ENV=production

# Production dependencies only (none today, but the step is ready for later)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Take ONLY the compiled JavaScript from the build stage; TypeScript and src/ stay behind
COPY --from=build /app/dist ./dist

# Run as the unprivileged "node" user (UID 1000) that the image already provides
USER node

EXPOSE 3000

# Start node directly: node is PID 1 and receives SIGTERM itself
CMD ["node", "dist/server.js"]
