# RentFlow API image for the Azure VM "rentflow-server". API only: the website is built and
# served by Cloudflare Pages, so this image contains no frontend build.
#
#   docker build -f deploy/azure/Dockerfile -t rentflow:api-<full-git-sha> .
#
# deploy/Dockerfile stays the single-host image that also serves the built SPA.

# ---- production dependencies of the API -------------------------------------------------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
# Only the workspace manifest: npm ci needs every workspace the lockfile names.
COPY frontend/package.json frontend/package.json
# Linux glibc x64/arm64: sharp installs its prebuilt libvips binary here.
RUN npm ci --workspace backend --include-workspace-root=false --omit=dev

# ---- runtime ----------------------------------------------------------------------------
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=5000 \
    UPLOAD_DIR=/data/uploads
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY backend/package.json backend/package.json
COPY backend/src backend/src
COPY backend/scripts/provision-vendor.js backend/scripts/backup.js backend/scripts/restore.js backend/scripts/integrity-audit.js backend/scripts/
RUN mkdir -p /data/uploads/equipment /data/uploads/evidence /data/uploads/receipts && chown -R node:node /data
USER node
VOLUME ["/data/uploads"]
EXPOSE 5000
# Readiness: MongoDB connected, transactions available, not shutting down.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5000)+'/api/v1/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# server.js refuses to start without NODE_ENV and the REQUIRED_IN_PRODUCTION variables.
CMD ["node", "backend/src/server.js"]
