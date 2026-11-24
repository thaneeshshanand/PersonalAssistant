#!/usr/bin/env node
// Fetches the speech model into resources/speech-model, the voice model into
// resources/voice-model and the wake model into resources/wake-model:
//   npm run speech:model
//
// The models are too large for git. Each comes from the one address in its
// manifest (speech-model.json, voice-model.json, wake-model.json), redirects only within
// Hugging Face's own download hosts, and every file must match its pinned
// SHA-256 before it is kept. A file that is already there and matches is left
// alone. The app itself never downloads.

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Each manifest and the folder its files go to. */
export const MODELS = [
  { manifest: 'speech-model.json', folder: 'speech-model' },
  { manifest: 'voice-model.json', folder: 'voice-model' },
  { manifest: 'wake-model.json', folder: 'wake-model' },
];

// Hugging Face answers a large file with a redirect to its own storage hosts.
const DOWNLOAD_HOSTS = [/^huggingface\.co$/, /^cdn-lfs[\w-]*\.(huggingface\.co|hf\.co)$/, /^cas-bridge\.xethub\.hf\.co$/];

export async function sha256Of(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function fetchChecked(url, hops = 0) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !DOWNLOAD_HOSTS.some((host) => host.test(parsed.hostname))) {
    throw new Error(`Refusing to download from ${parsed.hostname}`);
  }
  const response = await fetch(url, { redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) {
    if (hops >= 3) throw new Error('Too many redirects');
    return fetchChecked(new URL(response.headers.get('location') ?? '', url).toString(), hops + 1);
  }
  if (!response.ok || !response.body) throw new Error(`${response.status} for ${parsed.pathname}`);
  return response;
}

async function download(manifest, target, name, expected) {
  const file = join(target, name);
  if (existsSync(file) && statSync(file).size === expected.size && (await sha256Of(file)) === expected.sha256) {
    console.log(`ok    ${name}`);
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const draft = `${file}.part`;
  rmSync(draft, { force: true });
  const response = await fetchChecked(new URL(name, manifest.source).toString());
  const out = await open(draft, 'w');
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > expected.size) throw new Error(`${name} is larger than pinned`);
      hash.update(chunk);
      await out.write(chunk);
    }
  } finally {
    await out.close();
  }
  const digest = hash.digest('hex');
  if (size !== expected.size || digest !== expected.sha256) {
    rmSync(draft, { force: true });
    throw new Error(`${name} does not match its pinned hash`);
  }
  renameSync(draft, file);
  console.log(`got   ${name} (${Math.round(size / 1e6)} MB)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const model of MODELS) {
    const manifest = (await import(join(desktop, model.manifest), { with: { type: 'json' } })).default;
    const target = join(desktop, 'resources', model.folder);
    for (const [name, expected] of Object.entries(manifest.files)) await download(manifest, target, name, expected);
    console.log(`${manifest.name} is in ${target}`);
  }
}
