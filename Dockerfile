FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep && rm -rf /var/lib/apt/lists/*
ENV HOME=/home/node PATH=/home/node/.npm-global/bin:/opt/codex/bin:$PATH
RUN export HOME=/root && npm install --global --prefix /opt/codex --ignore-scripts --include=optional --no-audit --no-fund @openai/codex@0.179.0 && /opt/codex/bin/codex --version
RUN mkdir -p /run/codex-browser /mnt/data && chown node:node /run/codex-browser /mnt/data
WORKDIR /opt/web
COPY desktop/package*.json ./
RUN HOME=/root npm ci --omit=dev --ignore-scripts --no-fund --no-audit
COPY desktop/ ./
USER node
EXPOSE 17684
CMD ["node","server.mjs"]
