import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { downloadFile } from '../src/api-client.mjs';
import { calculateCredits, TOOL_DEFINITIONS } from '../src/tools.mjs';
import { handleJsonRpcMessage } from '../src/server.mjs';

const execFileAsync = promisify(execFile);
const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(PKG_ROOT, 'bin/cleanvideotext-mcp.mjs');

async function createSampleMp4(dir) {
  const out = path.join(dir, 'sample.mp4');
  await execFileAsync('ffmpeg', [
    '-y',
    '-f', 'lavfi',
    '-i', 'testsrc=duration=1.5:size=320x180:rate=15',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    out,
  ]);
  return out;
}

test('calculateCredits enforces 5s floor, 1 cr/s standard, and 2 cr/s auto_tracking', () => {
  assert.equal(calculateCredits(3, 'subtitles', 'no_tracking'), 5);
  assert.equal(calculateCredits(15.8, 'area', 'no_tracking'), 15);
  assert.equal(calculateCredits(15.8, 'area', 'auto_tracking'), 30);
  assert.equal(calculateCredits(3, 'area', 'auto_tracking'), 10);
  assert.equal(calculateCredits(300, 'auto', 'no_tracking'), 300);
});

test('MCP stdio binary responds cleanly to initialize, tools/list, and estimate_cost', async () => {
  const child = spawn(process.execPath, [BIN], { stdio: ['pipe', 'pipe', 'pipe'] });
  const responses = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    while (buf.includes('\n')) {
      const idx = buf.indexOf('\n');
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test', version: '1.0' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'estimate_cost', arguments: { durationSeconds: 20, mode: 'area', trackMode: 'auto_tracking' } },
  });
  child.stdin.end();

  await new Promise((resolve) => child.on('close', resolve));
  assert.equal(responses.length, 3);
  assert.equal(responses[0].result.serverInfo.name, 'cleanvideotext-mcp');
  assert.deepEqual(
    responses[1].result.tools.map((t) => t.name),
    TOOL_DEFINITIONS.map((t) => t.name),
  );
  const quote = JSON.parse(responses[2].result.content[0].text);
  assert.equal(quote.creditsRequired, 40);
  assert.equal(quote.creditRatePerSecond, 2);
});

test('get_balance tool authenticates via Bearer API key against REST API', async () => {
  let receivedAuth = '';
  const server = http.createServer((req, res) => {
    receivedAuth = req.headers.authorization || '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ plan: 'mini_pack', apiEnabled: true, credits: 300, availableCredits: 300, reservedCredits: 0 }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const resp = await handleJsonRpcMessage(
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'get_balance', arguments: {} } },
      { CLEANVIDEOTEXT_API_URL: `http://127.0.0.1:${port}`, CLEANVIDEOTEXT_API_KEY: 'cvt_live_test_key_12345678901234567890' },
    );
    assert.equal(receivedAuth, 'Bearer cvt_live_test_key_12345678901234567890');
    const body = JSON.parse(resp.result.content[0].text);
    assert.equal(body.apiEnabled, true);
    assert.equal(body.credits, 300);
  } finally {
    server.close();
  }
});

test('inspect_video and extract_grid_frames work on a real sample MP4 even without ffprobe', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cvt-mcp-sample-'));
  try {
    const sampleMp4 = await createSampleMp4(tmpDir);
    const inspectResp = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'inspect_video', arguments: { videoPath: sampleMp4 } },
    });
    assert.notEqual(inspectResp.result.isError, true, inspectResp.result.content[0]?.text);
    const info = JSON.parse(inspectResp.result.content[0].text);
    assert.ok(info.width > 0 && info.height > 0, 'video dimensions must be detected');
    assert.ok(info.durationSeconds > 0, 'video duration must be detected');
    assert.equal(info.hasSoftSubtitles, false);
    assert.equal(info.recommendedAction, 'use_cleanvideotext_ai');

    const gridResp = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'extract_grid_frames', arguments: { videoPath: sampleMp4, timestamps: [0.5], maxWidth: 480 } },
    });
    assert.notEqual(gridResp.result.isError, true, gridResp.result.content[0]?.text);
    assert.equal(gridResp.result.content.length, 2);
    assert.equal(gridResp.result.content[1].type, 'image');
    assert.equal(gridResp.result.content[1].mimeType, 'image/png');
    const pngBytes = Buffer.from(gridResp.result.content[1].data, 'base64');
    assert.deepEqual([...pngBytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const gridMeta = JSON.parse(gridResp.result.content[0].text);
    assert.match(gridMeta.timeMaskNote, /startSeconds/);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('clean_video rejects missing area boxes and unsupported .mkv container locally BEFORE touching network', async () => {
  let networkCalls = 0;
  const server = http.createServer((_req, res) => {
    networkCalls += 1;
    res.writeHead(500);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const env = {
    CLEANVIDEOTEXT_API_URL: `http://127.0.0.1:${port}`,
    CLEANVIDEOTEXT_API_KEY: 'cvt_live_test_key_12345678901234567890',
  };
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cvt-mcp-test-'));
  try {
    const sampleMp4 = await createSampleMp4(tmpDir);
    // 1. area mode without boxes -> rejected before upload
    const noBoxResp = await handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: { name: 'clean_video', arguments: { videoPath: sampleMp4, mode: 'area' } },
      },
      env,
    );
    assert.equal(noBoxResp.result.isError, true);
    assert.match(noBoxResp.result.content[0].text, /requires 1-8 normalized/);
    assert.equal(networkCalls, 0);

    // 2. .mkv container -> rejected before upload with lossless ffmpeg remux hint
    const fakeMkv = path.join(tmpDir, 'clip.mkv');
    await copyFile(sampleMp4, fakeMkv);
    const mkvResp = await handleJsonRpcMessage(
      {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: { name: 'clean_video', arguments: { videoPath: fakeMkv, mode: 'subtitles' } },
      },
      env,
    );
    assert.equal(mkvResp.result.isError, true);
    assert.match(mkvResp.result.content[0].text, /Unsupported container "\.mkv"/);
    assert.match(mkvResp.result.content[0].text, /ffmpeg -i/);
    assert.equal(networkCalls, 0);
  } finally {
    server.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('downloadFile automatically creates missing nested output directories', async () => {
  const payload = Buffer.from('mp4-binary-content');
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) });
    res.end(payload);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cvt-dl-test-'));
  try {
    const nestedDest = path.join(tmpDir, 'deep', 'nested', 'dir', 'cleaned.mp4');
    const saved = await downloadFile(`http://127.0.0.1:${port}/out.mp4`, nestedDest);
    assert.equal(saved.bytes, payload.length);
    const st = await stat(nestedDest);
    assert.equal(st.size, payload.length);
  } finally {
    server.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
