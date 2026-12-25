# cleanvideotext-mcp

[![CI](https://github.com/Nuco1231231321/cleanvideotext-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Nuco1231231321/cleanvideotext-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/Nuco1231231321/cleanvideotext-mcp/blob/main/LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-nuco1231231321-cleanvideotext-mcp-5224caf6/badge.svg)](https://www.tensorblock.co/mcp/servers/github-nuco1231231321-cleanvideotext-mcp-5224caf6)

Official zero-dependency **Model Context Protocol (MCP)** server for [CleanVideoText](https://cleanvideotext.com/mcp) — built for **Claude Code**, **Claude Desktop**, **Cursor**, **Windsurf**, **VS Code**, and autonomous video workflows.

## Why cleanvideotext-mcp?

- **Free local soft/hardsub pre-check (`inspect_video`)**: detects soft subtitle tracks via local `ffprobe`/`ffmpeg` and returns a zero-loss `ffmpeg` strip command so you spend **$0** when AI isn't needed.
- **Free 0–1000 coordinate grid frame extraction (`extract_grid_frames`)**: overlays a 10×10 coordinate grid directly onto extracted keyframes so multimodal agents read exact `[x1, y1, x2, y2]` box coordinates instead of guessing.
- **Fast, affordable cloud cleanup (`clean_video`)**: ~85s median turnaround for ≤30s clips, **up to 300s / 500 MB** per run, up to **1080p MP4** with original audio & aspect ratio, from **$0.023/sec** one-time packs (down to **$0.0037/sec** on plans).
- **Moving-target tracking (`auto_tracking`)**: follow jumping TikTok/channel watermarks or moving objects from any anchor frame (`timeMaskMs`, 2 credits/sec).
- **Zero-risk billing & privacy**: failed jobs automatically charge 0 credits; inputs and outputs auto-delete in 24h.

## Requirements

- **Node.js 20+** (zero npm runtime dependencies).
- **`ffmpeg`** on `PATH` for local inspection and grid frame extraction (`ffprobe` is used when available and automatically falls back to `ffmpeg`).

## Quick Setup

1. *(Optional for cloud tools)* Sign in at [cleanvideotext.com/history](https://cleanvideotext.com/history) (any paid pack from $6.90 unlocks API & MCP access) and create an API key (`cvt_live_...`). Local `inspect_video`, `extract_grid_frames`, and offline `estimate_cost` work without an API key.
2. Add the MCP server to your client:

### Claude Code
```bash
claude mcp add cleanvideotext -- npx -y github:Nuco1231231321/cleanvideotext-mcp
```

### Claude Desktop / Cursor / Windsurf (`.mcp.json` or `~/.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "cleanvideotext": {
      "command": "npx",
      "args": ["-y", "github:Nuco1231231321/cleanvideotext-mcp"],
      "env": {
        "CLEANVIDEOTEXT_API_KEY": "cvt_live_your_key_here"
      }
    }
  }
}
```

### Docker (stdio with bundled FFmpeg)
```bash
docker build -t cleanvideotext-mcp .
docker run -i --rm -e CLEANVIDEOTEXT_API_KEY="cvt_live_your_key_here" cleanvideotext-mcp
```

## Tools

| Tool | Cost | Purpose |
|---|---|---|
| `inspect_video` | Free (local) | Detect resolution, duration, codecs, and soft vs hardcoded subtitle tracks |
| `extract_grid_frames` | Free (local) | Extract 1–3 keyframes with a 0–1000 coordinate grid for exact box coordinates |
| `estimate_cost` | Free | Quote exact credits & live affordability before running |
| `clean_video` | 1 cr/s (2 cr/s tracking) | Upload MP4/MOV (≤500 MB), clean up to 300s, download clean 1080p MP4 |
| `get_job_status` | Free | Poll an async job and download once ready |
| `get_balance` | Free | Check live credits, reserved credits, plan tier, and limits |

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `CLEANVIDEOTEXT_API_KEY` | For cloud tools | *(none)* | Bearer API key (`cvt_live_...`) created at `/history` |
| `CLEANVIDEOTEXT_API_URL` | No | `https://cleanvideotext.com` | Override base URL for custom/staging endpoints |

## Moving-Target Tracking & Async Batch Notes

- **Segment-relative `timeMaskMs`**: `extract_grid_frames` reports `timeMaskMs` relative to `0s` of the source file. When calling `clean_video` with `startSeconds > 0` and `trackMode: "auto_tracking"`, pass `Math.max(0, Math.round((timestampSeconds - startSeconds) * 1000))` so the anchor frame aligns with the trimmed segment.
- **Async batch fan-out (`wait: false`)**: pass `wait: false` to `clean_video` to receive `{ id, status: "queued" }` immediately, then poll via `get_job_status` with `outputPath` to download finished 1080p MP4s.

## MCP Registry & Inspector

[![Nuco1231231321/cleanvideotext-mcp MCP server](https://glama.ai/mcp/servers/Nuco1231231321/cleanvideotext-mcp/badges/score.svg)](https://glama.ai/mcp/servers/Nuco1231231321/cleanvideotext-mcp)

Browse `cleanvideotext-mcp` tools, check its quality score on [Glama](https://glama.ai/mcp/servers/Nuco1231231321/cleanvideotext-mcp), or test the server online using [MCP Inspector](https://glama.ai/mcp/inspector).

## Documentation & Links

- MCP Guide: https://cleanvideotext.com/mcp
- Public REST API Docs: https://cleanvideotext.com/api-docs
- Online Video Text & Subtitle Remover: https://cleanvideotext.com/remove-subtitles-from-video
- License: MIT
