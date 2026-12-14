FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
COPY shared ./shared
COPY public ./public
COPY scripts/verify-production-build.mjs ./scripts/verify-production-build.mjs
RUN pnpm build

FROM python:3.12-slim-bookworm AS runtime
# Vision's pinned NumPy requires Python >=3.12. Keep the same Debian release as
# the Node build stage, and copy Node 24 rather than use bookworm's Python 3.11.
COPY --from=build /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates libgl1 libglib2.0-0 libgomp1 libatomic1 && rm -rf /var/lib/apt/lists/*
RUN groupadd --gid 1000 node && useradd --uid 1000 --gid node --create-home --shell /usr/sbin/nologin node
WORKDIR /app
COPY media-ai-service/requirements.txt /tmp/media-ai-requirements.txt
RUN python -m venv /opt/media-ai && /opt/media-ai/bin/pip install --no-cache-dir -r /tmp/media-ai-requirements.txt && rm /tmp/media-ai-requirements.txt
COPY media-ai-service/vision-requirements.txt /tmp/vision-requirements.txt
RUN python -m venv /opt/vision && /opt/vision/bin/pip install --no-cache-dir -r /tmp/vision-requirements.txt && rm /tmp/vision-requirements.txt
COPY media-ai-service ./media-ai-service
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY server ./server
COPY shared ./shared
COPY skills ./skills
COPY public ./public
RUN mkdir -p /var/lib/reframe && chown node:node /var/lib/reframe
USER node
ENV NODE_ENV=production PROVIDER_MODE=live HOST=0.0.0.0 PORT=4174 DATA_DIR=/var/lib/reframe FFMPEG_PATH=/usr/bin/ffmpeg MEDIA_AI_PYTHON=/opt/media-ai/bin/python MEDIA_AI_MODEL_DIR=/app/.models/media-ai VISION_MEDIA_PYTHON=/opt/vision/bin/python VISION_MEDIA_MODEL_DIR=/app/.models/vision
EXPOSE 4174
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:4174/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server/index.mjs"]
