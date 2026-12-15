# Build from the repo root: docker build -f server/Dockerfile -t julia-voice-proxy .
FROM node:22-alpine
WORKDIR /app
COPY server/voice-proxy.mjs server/verify-proxy.mjs server/miu-connector-launch.mjs ./server/
ENV HOST=0.0.0.0 PORT=8787
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/voice-proxy.mjs"]
