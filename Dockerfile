# Choir rehearsal app. Node standard library only - no npm installs.
FROM node:22-slim
WORKDIR /app
COPY --chown=node:node . .
USER node
ENV PORT=8137 HOST=0.0.0.0
EXPOSE 8137
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8137/api/songs').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
