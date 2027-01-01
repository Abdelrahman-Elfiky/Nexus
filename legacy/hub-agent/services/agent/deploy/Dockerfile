# Nexus Agent — cloud / container image.
# STATUS: written but NOT built or run in Phase 3 (Docker is not installed on the dev machine, by decision).
# Build context must be the repository root:   docker build -f services/agent/deploy/Dockerfile -t nexus-agent .
FROM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json .npmrc ./
COPY packages/protocol-ts packages/protocol-ts
COPY services/agent services/agent
RUN pnpm install --frozen-lockfile --filter @nexus/agent... \
 && pnpm --filter @nexus/protocol build \
 && pnpm --filter @nexus/agent build \
 && pnpm deploy --filter @nexus/agent --prod /out

FROM node:22-slim
# Run as an unprivileged user; the agent also refuses to start as root / elevated.
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin nexus \
 && mkdir -p /data /workspace && chown nexus:nexus /data /workspace
COPY --from=build /out /opt/nexus-agent
ENV NEXUS_AGENT_HOME=/data NODE_ENV=production
USER nexus
WORKDIR /workspace
VOLUME ["/data"]
# No EXPOSE: the agent only makes OUTBOUND connections (to the hub). Its local API binds 127.0.0.1 inside the container.
ENTRYPOINT ["node", "/opt/nexus-agent/dist/cli.js"]
CMD ["run"]
