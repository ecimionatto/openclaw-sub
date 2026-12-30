FROM node:22-bookworm-slim

ENV CLAWSUB_HOME=/home/node/.clawsub \
    NODE_ENV=production

WORKDIR /app

COPY . .

# Install openclaw-sub from repo plus companion CLIs; no tokens baked in
RUN npm install -g . openclaw @anthropic-ai/claude-code @openai/codex \
    && mkdir -p /home/node/.clawsub \
    && chmod +x /app/scripts/docker-entrypoint.sh \
    && chown -R node:node /home/node/.clawsub

USER node

WORKDIR /workspace

ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]
CMD []
