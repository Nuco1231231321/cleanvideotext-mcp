FROM node:20-alpine

LABEL org.opencontainers.image.source="https://github.com/Nuco1231231321/cleanvideotext-mcp"
LABEL org.opencontainers.image.description="Official CleanVideoText MCP server: free local soft/hardsub pre-check, 0-1000 coordinate grid frame extraction, and fast cloud AI video text, subtitle, logo, and moving-watermark removal."
LABEL org.opencontainers.image.licenses="MIT"
LABEL io.modelcontextprotocol.server.name="io.github.Nuco1231231321/cleanvideotext-mcp"

RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY package.json server.json glama.json LICENSE README.md ./
COPY bin ./bin
COPY src ./src

USER node
ENTRYPOINT ["node", "bin/cleanvideotext-mcp.mjs"]
