# cleanvideotext-mcp

Official zero-dependency **Model Context Protocol (MCP)** server for [CleanVideoText](https://cleanvideotext.com/mcp) — built for **Claude Code**, **Cursor**, **Windsurf**, and autonomous video workflows.

## Why cleanvideotext-mcp?

- **Free local soft/hardsub pre-check (`inspect_video`)**: detects soft subtitle streams via local `ffprobe` and returns a zero-loss `ffmpeg` command so you spend **$0** when AI isn't needed.
- **Free 0–1000 coordinate grid frame extraction (`extract_grid_frames`)**: overlays a 10×10 grid directly onto extracted keyframes so multimodal agents read exact `[x1, y1, x2, y2]` box coordinates instead of guessing.
- **Fast, affordable cloud cleanup (`clean_video`)**: Dec 2026 median **~85 seconds** for ≤30s clips, **up to 300s / 500 MB** per run, up to **1080p** MP4 with original audio, from **$0.023/sec** one-time packs (down to **$0.0037/sec** on plans).
- **Moving-target tracking (`auto_tracking`)**: follow jumping TikTok/AI watermarks or moving objects from any anchor frame (`timeMaskMs`, 2 credits/sec).
- **Zero-risk billing**: failed jobs automatically charge 0 credits; inputs and outputs auto-delete in 24h.

## Requirements

- **Node.js 20+** (zero npm runtime dependencies).
- **`ffmpeg`** on `PATH` for local inspection and grid frame extraction (`ffprobe` is used when available and automatically falls back to `ffmpeg` if missing).

## Quick Setup

1. Sign in at [cleanvideotext.com/history](https://cleanvideotext.com/history) (any paid pack from $6.90 unlocks API & MCP access) and create an API key (`cvt_live_...`).
2. Add to your MCP config (`.mcp.json`, `~/.cursor/mcp.json`, or Claude Desktop config):

```json
{
  "mcpServers": {
    "cleanvideotext": {
      "command": "npx",
      "args": ["-y", "cleanvideotext-mcp"],
      "env": {
        "CLEANVIDEOTEXT_API_KEY": "cvt_live_your_key_here"
      }
    }
  }
}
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
| `CLEANVIDEOTEXT_API_KEY` | For cloud tools | *(none)* | Bearer API key (`cvt_live_...`) created at `/history` (local `inspect_video`, `extract_grid_frames`, and offline `estimate_cost` work without a key) |
| `CLEANVIDEOTEXT_API_URL` | No | `https://cleanvideotext.com` | Override base URL for custom/staging endpoints |

## Moving-Target Tracking & Async Batch Notes

- **Segment-relative `timeMaskMs`**: `extract_grid_frames` reports `timeMaskMs` relative to `0s` of the source file. If you call `clean_video` with `startSeconds > 0` and `trackMode: "auto_tracking"`, pass `Math.max(0, Math.round((timestampSeconds - startSeconds) * 1000))` so the anchor timestamp aligns with the trimmed segment.
- **Async batch fan-out (`wait: false`)**: pass `wait: false` to `clean_video` to get `{ id, status: "queued" }` immediately without blocking, then poll each job via `get_job_status` with `outputPath` to download finished 1080p MP4s.

## Documentation

- MCP Guide: https://cleanvideotext.com/mcp
- Public REST API Docs: https://cleanvideotext.com/api-docs
- License: MIT
