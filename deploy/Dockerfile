# RentFlow — production image (Phase 10D). PREPARED, NOT YET BUILT: Docker was not
# available on the development machine, so this file has never been executed.
# See docs/DEPLOYMENT-GUIDE.md before using it.
#
#   docker build -f deploy/Dockerfile -t rentflow:<git-sha> .
#
# One image = one process: the Express API, its background workers, and the
# built React app served at the same origin. Runs as the unprivileged `node` user.

# ---- build the frontend --------------------------------------------------------
FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci --workspace frontend --include-workspace-root=false
COPY frontend frontend
# Same-origin deployment: the browser calls /api/v1 on the page's own origin.
ENV VITE_API_BASE_URL=/api/v1
RUN npm run build -w frontend

# ---- production dependencies of the API -------------------------------------------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
# Linux glibc x64/arm64: sharp installs its prebuilt libvips binary here.
RUN npm ci --workspace backend --include-workspace-root=false --omit=dev

# ---- runtime -------------------------------------------------------------------------
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=5000 \
    UPLOAD_DIR=/data/uploads \
    FRONTEND_DIST_DIR=/app/frontend/dist
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY backend/package.json backend/package.json
COPY backend/src backend/src
COPY backend/scripts/provision-vendor.js backend/scripts/backup.js backend/scripts/restore.js backend/scripts/integrity-audit.js backend/scripts/
COPY --from=web /app/frontend/dist frontend/dist
RUN mkdir -p /data/uploads/equipment /data/uploads/evidence /data/uploads/receipts && chown -R node:node /data
USER node
VOLUME ["/data/uploads"]
EXPOSE 5000
# Readiness: MongoDB connected, transactions available, not shutting down.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5000)+'/api/v1/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# server.js refuses to start without NODE_ENV and the REQUIRED_IN_PRODUCTION variables.
CMD ["node", "backend/src/server.js"]
