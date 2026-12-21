import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const DEFAULT_BASE_URL = 'https://cleanvideotext.com';

export function getApiConfig(env = process.env) {
  const baseUrl = (env.CLEANVIDEOTEXT_API_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
  const apiKey = (env.CLEANVIDEOTEXT_API_KEY || '').trim();
  return { baseUrl, apiKey };
}

function requireKey(env = process.env) {
  const cfg = getApiConfig(env);
  if (!cfg.apiKey) {
    throw new Error(
      'CLEANVIDEOTEXT_API_KEY is not set. Create a key at https://cleanvideotext.com/history (requires any paid pack or plan from $6.90).',
    );
  }
  return cfg;
}

async function apiJson(route, { method = 'GET', body, env = process.env } = {}) {
  const { baseUrl, apiKey } = requireKey(env);
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.message || data?.error || `HTTP ${res.status}`;
    const err = new Error(`CleanVideoText API error (${res.status}): ${msg}`);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export async function getBalance(env = process.env) {
  return apiJson('/api/v1/balance', { env });
}

export async function uploadLocalVideo(videoPath, env = process.env) {
  const resolved = path.resolve(videoPath);
  const info = await stat(resolved);
  const ext = path.extname(resolved).toLowerCase();
  const contentType = ext === '.mov' ? 'video/quicktime' : 'video/mp4';
  const intent = await apiJson('/api/v1/uploads', {
    method: 'POST',
    body: { filename: path.basename(resolved), size: info.size, contentType },
    env,
  });

  const putRes = await fetch(intent.uploadUrl, {
    method: 'PUT',
    headers: {
      ...(intent.headers || {}),
      'Content-Length': String(info.size),
    },
    body: createReadStream(resolved),
    duplex: 'half',
  });
  if (!putRes.ok) {
    throw new Error(`Direct R2 upload failed with HTTP ${putRes.status}`);
  }
  return {
    downloadUrl: intent.downloadUrl,
    token: intent.token,
    sizeBytes: info.size,
  };
}

export async function submitCleanupJob(payload, env = process.env) {
  return apiJson('/api/v1/jobs', { method: 'POST', body: payload, env });
}

export async function getJobStatus(jobId, env = process.env) {
  return apiJson(`/api/v1/jobs/${encodeURIComponent(jobId)}`, { env });
}

export async function downloadFile(url, outputPath) {
  const resolved = path.resolve(outputPath);
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download cleaned video (HTTP ${res.status})`);
  }
  await mkdir(path.dirname(resolved), { recursive: true });
  await pipeline(Readable.fromWeb(res.body), createWriteStream(resolved));
  const saved = await stat(resolved);
  return { outputPath: resolved, bytes: saved.size };
}
