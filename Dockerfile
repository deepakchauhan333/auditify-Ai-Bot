# Playwright's own image, pinned to the version in package.json. Chromium and
# every system library it needs are already present — installing them by hand on
# a plain node image is where most of the pain in containerising this lives.
FROM mcr.microsoft.com/playwright:v1.62.1-noble

ENV NODE_ENV=production \
    RILLEX_DB_FILE=/data/rillex.db

WORKDIR /app

# Dependencies first, so a source change does not reinstall better-sqlite3 —
# it compiles native code and is by far the slowest step.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# SQLite, captured HTML and screenshots all live here. Mount a volume on it, or
# every scan disappears when the container restarts.
RUN mkdir -p /data && chown -R pwuser:pwuser /data /app

# The image ships a non-root user. A crawler that renders untrusted pages should
# not be running as root.
USER pwuser

EXPOSE 7788

# Loopback is the default for good reason, but a container needs to accept
# connections from outside itself. The server refuses to start on a non-loopback
# host unless auth is enabled and at least one user exists — see src/server/index.js.
ENV RILLEX_HOST=0.0.0.0

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:7788/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server/index.js"]
