import crypto from 'node:crypto';
import path from 'node:path';
import {
  downloadFile,
  getApiConfig,
  getBalance,
  getJobStatus,
  submitCleanupJob,
  uploadLocalVideo,
} from './api-client.mjs';
import { extractGridFrames, inspectVideo } from './local-video.mjs';

const MIN_BILLABLE_SECONDS = 5;
const MAX_JOB_SECONDS = 300;

export function calculateCredits(seconds, mode = 'auto', trackMode = 'no_tracking') {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(Math.round(seconds * 1000) / 1000) : 0;
  if (safe <= 0) return 0;
  const rate = mode === 'area' && trackMode === 'auto_tracking' ? 2 : 1;
  return Math.max(MIN_BILLABLE_SECONDS, safe) * rate;
}

export const TOOL_DEFINITIONS = [
  {
    name: 'inspect_video',
    description:
      'FREE local pre-check via ffprobe: inspects resolution, duration, fps, codecs, file size, and soft vs hardcoded subtitle tracks. If soft subtitles exist, returns a zero-loss FFmpeg strip command ($0) instead of cloud AI.',
    inputSchema: {
      type: 'object',
      properties: {
        videoPath: { type: 'string', description: 'Absolute or relative path to the local MP4/MOV/MKV file.' },
      },
      required: ['videoPath'],
    },
  },
  {
    name: 'extract_grid_frames',
    description:
      'FREE local visual helper via ffmpeg: extracts 1-3 keyframes overlaid with a 0-1000 normalized coordinate grid (green lines every 100 units, yellow center crosshairs at 500) so you can inspect the frames and pick exact [x1,y1,x2,y2] boxes for area removal or moving-target tracking.',
    inputSchema: {
      type: 'object',
      properties: {
        videoPath: { type: 'string', description: 'Path to local video file.' },
        timestamps: {
          type: 'array',
          items: { type: 'number' },
          description: 'Optional up to 3 timestamps in seconds to extract. Defaults to 15%, 50%, 85% of duration.',
        },
        maxWidth: { type: 'number', description: 'Max preview width in pixels (default 960).' },
      },
      required: ['videoPath'],
    },
  },
  {
    name: 'estimate_cost',
    description:
      'FREE credit & time quote: calculates exact CleanVideoText credits (1 cr/s standard, 2 cr/s auto_tracking, 5-credit min floor, up to 300s per run) and compares against live balance if CLEANVIDEOTEXT_API_KEY is configured.',
    inputSchema: {
      type: 'object',
      properties: {
        durationSeconds: { type: 'number', description: 'Length of the selected segment in seconds (1 to 300).' },
        mode: { type: 'string', enum: ['auto', 'subtitles', 'all', 'area'], default: 'subtitles' },
        trackMode: { type: 'string', enum: ['no_tracking', 'auto_tracking'], default: 'no_tracking' },
      },
      required: ['durationSeconds'],
    },
  },
  {
    name: 'clean_video',
    description:
      'PAID cloud AI video cleanup (~85s median for <=30s clips, up to 300s / 500 MB, exports up to 1080p MP4 with original audio). Uploads local MP4/MOV, submits job (auto/subtitles/all/area with 0-1000 JSON boxes and optional auto_tracking), and optionally waits + downloads to outputPath.',
    inputSchema: {
      type: 'object',
      properties: {
        videoPath: { type: 'string', description: 'Local MP4 or MOV path (up to 500 MB).' },
        mode: { type: 'string', enum: ['auto', 'subtitles', 'all', 'area'], default: 'subtitles' },
        areaKind: { type: 'string', enum: ['text', 'object', 'logo', 'watermark'], default: 'text' },
        trackMode: {
          type: 'string',
          enum: ['no_tracking', 'auto_tracking'],
          default: 'no_tracking',
          description: 'Use auto_tracking (2 cr/s) in area mode to track a moving watermark or object from timeMaskMs.',
        },
        timeMaskMs: {
          type: 'number',
          default: 0,
          description: 'Millisecond offset (relative to startSeconds inside the trimmed segment) where the boxes align with the moving target.',
        },
        boxes: {
          type: 'array',
          description: 'Required for area mode: 1-8 normalized [0..1000] boxes ({x1,y1,x2,y2}).',
          items: {
            type: 'object',
            properties: {
              x1: { type: 'number' },
              y1: { type: 'number' },
              x2: { type: 'number' },
              y2: { type: 'number' },
            },
            required: ['x1', 'y1', 'x2', 'y2'],
          },
        },
        startSeconds: { type: 'number', default: 0 },
        endSeconds: { type: 'number', description: 'Optional end second (defaults to full clip up to 300s).' },
        outputPath: { type: 'string', description: 'Optional local destination path when wait=true.' },
        wait: { type: 'boolean', default: true, description: 'Set false to return jobId immediately for batch fan-out.' },
        pollIntervalMs: { type: 'number', default: 5000 },
        timeoutSeconds: { type: 'number', default: 600 },
      },
      required: ['videoPath'],
    },
  },
  {
    name: 'get_job_status',
    description: 'Polls a CleanVideoText job by ID and optionally downloads the finished 1080p MP4 to outputPath.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Job ID returned by clean_video.' },
        outputPath: { type: 'string', description: 'Optional local file path to save the completed video.' },
      },
      required: ['jobId'],
    },
  },
  {
    name: 'get_balance',
    description: 'Checks live CleanVideoText credit balance, reserved credits, plan tier, and active API limits.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

export async function callTool(name, args = {}, env = process.env) {
  if (name === 'inspect_video') {
    const result = await inspectVideo(args.videoPath);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  }

  if (name === 'extract_grid_frames') {
    const result = await extractGridFrames({
      videoPath: args.videoPath,
      timestamps: args.timestamps,
      maxWidth: args.maxWidth,
    });
    const content = [
      {
        type: 'text',
        text: JSON.stringify(
          {
            video: result.video,
            gridSpec: result.gridSpec,
            extractedTimestamps: result.frames.map((f) => ({
              timestampSeconds: f.timestampSeconds,
              timeMaskMs: f.timeMaskMs,
            })),
            timeMaskNote:
              'timeMaskMs above is relative to video 0s. When calling clean_video with startSeconds > 0 and trackMode="auto_tracking", subtract startSeconds * 1000 so timeMaskMs is relative to the trimmed segment start.',
          },
          null,
          2,
        ),
      },
      ...result.frames.map((f) => ({
        type: 'image',
        data: f.base64,
        mimeType: f.mimeType,
      })),
    ];
    return { content };
  }

  if (name === 'estimate_cost') {
    const duration = Number(args.durationSeconds);
    const mode = args.mode || 'subtitles';
    const trackMode = args.trackMode || 'no_tracking';
    if (!Number.isFinite(duration) || duration < 1 || duration > MAX_JOB_SECONDS) {
      throw new Error(`durationSeconds must be between 1 and ${MAX_JOB_SECONDS}.`);
    }
    const credits = calculateCredits(duration, mode, trackMode);
    const quote = {
      durationSeconds: duration,
      mode,
      trackMode: mode === 'area' ? trackMode : 'no_tracking',
      creditRatePerSecond: mode === 'area' && trackMode === 'auto_tracking' ? 2 : 1,
      creditsRequired: credits,
      estimatedUsdMiniPack: Number((credits * 0.023).toFixed(3)),
      estimatedUsdStudioPlan: Number((credits * 0.0037).toFixed(4)),
      estimatedTurnaroundNote: duration <= 30 ? '~1-3 min (Dec 2026 median ~85s)' : '~3-10 min depending on length',
      failedJobCharge: 0,
    };
    if (getApiConfig(env).apiKey) {
      try {
        const bal = await getBalance(env);
        quote.accountBalance = bal.availableCredits;
        quote.apiEnabled = bal.apiEnabled;
        quote.canAfford = Boolean(bal.apiEnabled && bal.availableCredits >= credits);
      } catch {
        // Offline quote still succeeds if API is unreachable.
      }
    }
    return { content: [{ type: 'text', text: JSON.stringify(quote, null, 2) }] };
  }

  if (name === 'get_balance') {
    const balance = await getBalance(env);
    return { content: [{ type: 'text', text: JSON.stringify(balance, null, 2) }] };
  }

  if (name === 'get_job_status') {
    const status = await getJobStatus(args.jobId, env);
    if (status.status === 'completed' && status.downloadUrl && args.outputPath) {
      const saved = await downloadFile(status.downloadUrl, args.outputPath);
      status.savedTo = saved.outputPath;
      status.savedBytes = saved.bytes;
    }
    return { content: [{ type: 'text', text: JSON.stringify(status, null, 2) }] };
  }

  if (name === 'clean_video') {
    const info = await inspectVideo(args.videoPath);
    const ext = path.extname(info.path).toLowerCase();
    if (!['.mp4', '.mov'].includes(ext)) {
      const remuxOut = path.join(path.dirname(info.path), `${path.basename(info.path, ext)}.mp4`);
      throw new Error(
        `Unsupported container "${ext || 'unknown'}". CleanVideoText cloud cleanup accepts .mp4 or .mov — remux losslessly first with: ffmpeg -i "${info.path}" -c copy "${remuxOut}"`,
      );
    }
    if (!info.eligibility.withinSizeLimit) {
      throw new Error(`File is ${info.sizeMB} MB, exceeding the 500 MB upload limit.`);
    }
    if (!Number.isFinite(info.durationSeconds) || info.durationSeconds < 0.8) {
      throw new Error('Could not read a valid video duration (>= 0.8s) from local file.');
    }
    if (!info.eligibility.withinUploadDuration) {
      throw new Error(`Video duration (${info.durationSeconds}s) exceeds the 30-minute (1800s) upload limit.`);
    }
    const startSeconds = Number(args.startSeconds ?? 0);
    const endSeconds = Number(args.endSeconds ?? Math.min(info.durationSeconds, startSeconds + MAX_JOB_SECONDS));
    if (
      !Number.isFinite(startSeconds) ||
      !Number.isFinite(endSeconds) ||
      startSeconds < 0 ||
      endSeconds <= startSeconds ||
      endSeconds > info.durationSeconds + 0.05
    ) {
      throw new Error(`Invalid segment range [${startSeconds}, ${endSeconds}] for a ${info.durationSeconds}s video.`);
    }
    const segmentLength = endSeconds - startSeconds;
    if (segmentLength > MAX_JOB_SECONDS) {
      throw new Error(`Selected segment must be <= ${MAX_JOB_SECONDS} seconds.`);
    }
    if (info.durationSeconds >= MIN_BILLABLE_SECONDS && segmentLength < MIN_BILLABLE_SECONDS) {
      throw new Error(`Selected segment must be at least ${MIN_BILLABLE_SECONDS} seconds on videos >= ${MIN_BILLABLE_SECONDS}s.`);
    }
    const mode = args.mode || 'subtitles';
    if (mode === 'area') {
      if (!Array.isArray(args.boxes) || args.boxes.length === 0 || args.boxes.length > 8) {
        throw new Error('area mode requires 1-8 normalized [0..1000] boxes ({x1, y1, x2, y2}) before uploading.');
      }
      for (const b of args.boxes) {
        if (
          !b ||
          typeof b.x1 !== 'number' ||
          typeof b.y1 !== 'number' ||
          typeof b.x2 !== 'number' ||
          typeof b.y2 !== 'number' ||
          !Number.isFinite(b.x1) ||
          !Number.isFinite(b.y1) ||
          !Number.isFinite(b.x2) ||
          !Number.isFinite(b.y2) ||
          b.x1 < 0 ||
          b.y1 < 0 ||
          b.x2 > 1000 ||
          b.y2 > 1000 ||
          b.x2 <= b.x1 ||
          b.y2 <= b.y1
        ) {
          throw new Error('Each box in area mode must satisfy 0 <= x1 < x2 <= 1000 and 0 <= y1 < y2 <= 1000.');
        }
      }
    }
    const rawTimeMaskMs = Number(args.timeMaskMs ?? 0);
    if (!Number.isFinite(rawTimeMaskMs) || rawTimeMaskMs < 0) {
      throw new Error('timeMaskMs must be a non-negative number (milliseconds relative to startSeconds).');
    }
    const uploaded = await uploadLocalVideo(info.path, env);
    const requestKey = `mcp_${crypto.randomBytes(12).toString('hex')}`;
    const created = await submitCleanupJob(
      {
        requestKey,
        mode,
        areaKind: args.areaKind || 'text',
        trackMode: mode === 'area' ? (args.trackMode || 'no_tracking') : 'no_tracking',
        timeMaskMs: rawTimeMaskMs,
        ...(args.boxes ? { boxes: args.boxes, width: info.width, height: info.height } : {}),
        videoUrl: uploaded.downloadUrl,
        videoToken: uploaded.token,
        durationSeconds: info.durationSeconds,
        startSeconds,
        endSeconds,
        inputBytes: uploaded.sizeBytes,
      },
      env,
    );

    if (args.wait === false) {
      return { content: [{ type: 'text', text: JSON.stringify(created, null, 2) }] };
    }

    const pollMs = Math.max(2000, Number(args.pollIntervalMs ?? 5000));
    const deadline = Date.now() + Math.max(30, Number(args.timeoutSeconds ?? 600)) * 1000;
    let latest = created;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      latest = await getJobStatus(created.id, env);
      if (latest.status === 'completed' || latest.status === 'failed') break;
    }

    if (latest.status === 'completed' && latest.downloadUrl) {
      const dest =
        args.outputPath ||
        path.join(path.dirname(info.path), `${path.basename(info.path, path.extname(info.path))}-clean.mp4`);
      const saved = await downloadFile(latest.downloadUrl, dest);
      latest.savedTo = saved.outputPath;
      latest.savedBytes = saved.bytes;
    }

    return { content: [{ type: 'text', text: JSON.stringify(latest, null, 2) }] };
  }

  throw new Error(`Unknown tool: ${name}`);
}
