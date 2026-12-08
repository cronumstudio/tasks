# Tasks on its own, for development and for trying the module: self-hosted
# installs run Cronum Work's image (https://github.com/cronumstudio/work).
# Minimal image: the app has no npm dependencies (it uses the built-in node:sqlite).
FROM node:24-alpine

# tzdata: so "today" and due dates match your time zone (set TZ; UTC by default).
# su-exec: to drop privileges after fixing the data volume.
ENV TZ=UTC
RUN apk add --no-cache tzdata wget su-exec

# Where the image comes from. `image.source` is what GHCR uses to link it to
# its repository, and `image.licenses` makes the license travel with it.
LABEL org.opencontainers.image.title="Tasks" \
      org.opencontainers.image.description="Self-hosted task app with shared lists and a remote MCP server" \
      org.opencontainers.image.source="https://github.com/cronumstudio/tasks" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

WORKDIR /app

# Only the application code.
COPY package.json ./
COPY server ./server
COPY public ./public
COPY scripts ./scripts
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh

# Data lives in a volume so it survives updates.
ENV DATA_DIR=/data \
    NODE_ENV=production \
    PORT=3456 \
    HOST=0.0.0.0
# The code in /app stays owned by root: the app can read it but not change it.
RUN mkdir -p /data && chown node:node /data

# It starts as root only to fix the permissions of /data; the entrypoint
# switches right away to the "node" user (or the PUID/PGID you set).
EXPOSE 3456
VOLUME ["/data"]

# It reads $PORT instead of a fixed number, so overriding the port can't
# silently break the health check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server/index.js"]
