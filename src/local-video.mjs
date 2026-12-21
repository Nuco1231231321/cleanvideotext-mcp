import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const MAX_UPLOAD_SECONDS = 30 * 60;
const MAX_JOB_SECONDS = 300;

function parseFps(rate) {
  if (!rate || typeof rate !== 'string') return null;
  const [n, d] = rate.split('/').map(Number);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return null;
  return Math.round((n / d) * 1000) / 1000;
}

function parseFfmpegStderr(stderr) {
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const durationSeconds = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : 0;
  const videoLine = stderr.split('\n').find((l) => /Stream\s+#\d+:\d+.*Video:/i.test(l)) || '';
  const audioLine = stderr.split('\n').find((l) => /Stream\s+#\d+:\d+.*Audio:/i.test(l)) || '';
  const subLines = stderr.split('\n').filter((l) => /Stream\s+#\d+:\d+.*Subtitle:/i.test(l));
  const dimMatch = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
  const fpsMatch = videoLine.match(/(\d+(?:\.\d+)?)\s*fps\b/i);
  const vCodecMatch = videoLine.match(/Video:\s*([a-zA-Z0-9_]+)/i);
  const aCodecMatch = audioLine.match(/Audio:\s*([a-zA-Z0-9_]+)/i);
  return {
    durationSeconds,
    width: dimMatch ? Number(dimMatch[1]) : 0,
    height: dimMatch ? Number(dimMatch[2]) : 0,
    fps: fpsMatch ? Number(fpsMatch[1]) : null,
    videoCodec: vCodecMatch ? vCodecMatch[1] : null,
    audioCodec: aCodecMatch ? aCodecMatch[1] : null,
    subtitles: subLines.map((line, idx) => ({
      index: idx,
      codec: (line.match(/Subtitle:\s*([a-zA-Z0-9_]+)/i) || [])[1] ?? null,
      language: (line.match(/\(([a-z]{2,3})\)/i) || [])[1] ?? null,
      title: null,
    })),
  };
}

export async function inspectVideo(videoPath) {
  const resolved = path.resolve(videoPath);
  const fileStat = await stat(resolved);

  let durationSeconds = 0;
  let width = 0;
  let height = 0;
  let fps = null;
  let videoCodec = null;
  let audioCodec = null;
  let softSubtitleTracks = [];

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', resolved],
      { maxBuffer: 10 * 1024 * 1024, timeout: 30_000 },
    );
    const data = JSON.parse(stdout || '{}');
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const video = streams.find((s) => s.codec_type === 'video') ?? null;
    const audio = streams.find((s) => s.codec_type === 'audio') ?? null;
    const subtitles = streams.filter((s) => s.codec_type === 'subtitle');

    durationSeconds = Number(data.format?.duration ?? video?.duration ?? 0);
    width = Number(video?.width ?? 0);
    height = Number(video?.height ?? 0);
    fps = parseFps(video?.avg_frame_rate) ?? parseFps(video?.r_frame_rate);
    videoCodec = video?.codec_name ?? null;
    audioCodec = audio?.codec_name ?? null;
    softSubtitleTracks = subtitles.map((s) => ({
      index: s.index,
      codec: s.codec_name ?? null,
      language: s.tags?.language ?? null,
      title: s.tags?.title ?? null,
    }));
  } catch (probeErr) {
    if (probeErr?.code !== 'ENOENT') throw probeErr;
    // Fallback when only `ffmpeg` is installed (common with static builds).
    let stderr = '';
    try {
      await execFileAsync('ffmpeg', ['-hide_banner', '-i', resolved], { timeout: 30_000 });
    } catch (ffErr) {
      if (ffErr?.code === 'ENOENT') {
        throw new Error('Neither ffprobe nor ffmpeg was found on PATH. Install ffmpeg to use local video inspection.');
      }
      stderr = String(ffErr?.stderr || '');
    }
    const parsed = parseFfmpegStderr(stderr);
    durationSeconds = parsed.durationSeconds;
    width = parsed.width;
    height = parsed.height;
    fps = parsed.fps;
    videoCodec = parsed.videoCodec;
    audioCodec = parsed.audioCodec;
    softSubtitleTracks = parsed.subtitles;
  }

  const hasSoftSubtitles = softSubtitleTracks.length > 0;
  const ext = path.extname(resolved).toLowerCase();
  const baseName = path.basename(resolved, ext);
  const strippedPath = path.join(path.dirname(resolved), `${baseName}-nosubs${ext || '.mp4'}`);

  return {
    path: resolved,
    sizeBytes: fileStat.size,
    sizeMB: Math.round((fileStat.size / (1024 * 1024)) * 100) / 100,
    width,
    height,
    fps,
    durationSeconds: Number.isFinite(durationSeconds) ? Math.round(durationSeconds * 100) / 100 : 0,
    videoCodec,
    audioCodec,
    hasSoftSubtitles,
    softSubtitleTracks,
    recommendedAction: hasSoftSubtitles ? 'strip_with_ffmpeg_free' : 'use_cleanvideotext_ai',
    freeFfmpegCommand: hasSoftSubtitles
      ? `ffmpeg -i "${resolved}" -map 0 -map -0:s -c copy "${strippedPath}"`
      : null,
    eligibility: {
      withinSizeLimit: fileStat.size <= MAX_UPLOAD_BYTES,
      withinUploadDuration: durationSeconds <= MAX_UPLOAD_SECONDS,
      fitsSingleJob: durationSeconds <= MAX_JOB_SECONDS,
      willDownscaleTo1080p: Math.max(width, height) > 1920,
      maxUploadMB: 500,
      maxJobSeconds: MAX_JOB_SECONDS,
    },
  };
}

/**
 * Extracts 1-3 keyframes overlaid with a 10x10 normalized [0..1000] grid
 * (each cell = 100 units; yellow centerlines mark x=500 and y=500) so an AI
 * agent can inspect the frames and supply exact [x1, y1, x2, y2] boxes.
 */
export async function extractGridFrames({ videoPath, timestamps, maxWidth = 960 }) {
  const info = await inspectVideo(videoPath);
  const duration = Math.max(0.1, info.durationSeconds);
  const safeWidth = Math.max(320, Math.min(1280, Math.round(maxWidth)));

  let points = Array.isArray(timestamps) && timestamps.length > 0
    ? timestamps.map(Number).filter((t) => Number.isFinite(t) && t >= 0 && t <= duration).slice(0, 3)
    : [Math.min(duration * 0.15, Math.max(0, duration - 0.1)), duration * 0.5, Math.max(0, duration * 0.85)];

  if (points.length === 0) points = [0];
  points = [...new Set(points.map((t) => Math.round(t * 100) / 100))];

  const frames = [];
  for (const ts of points) {
    const vf = [
      `scale='min(${safeWidth},iw)':-2`,
      'drawgrid=w=iw/10:h=ih/10:t=1:c=lime@0.65',
      'drawgrid=w=iw/2:h=ih/2:t=2:c=yellow@0.85',
    ].join(',');
    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(ts),
        '-i',
        info.path,
        '-frames:v',
        '1',
        '-vf',
        vf,
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 15 * 1024 * 1024, timeout: 30_000 },
    );
    frames.push({
      timestampSeconds: ts,
      timeMaskMs: Math.round(ts * 1000),
      mimeType: 'image/png',
      base64: stdout.toString('base64'),
    });
  }

  return {
    video: { width: info.width, height: info.height, durationSeconds: info.durationSeconds },
    gridSpec: 'Normalized 0-1000 coordinate system: green lines every 100 units, yellow center crosshairs at 500.',
    frames,
  };
}
