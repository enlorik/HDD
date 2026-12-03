// Public execution goes exclusively to an authenticated, isolated Judge0.
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { expandKotlinLibrary } from './kotlinLibrary.js';
import { LIMITS, mapJudge0Result } from './judge0.js';

const LANGUAGES = Object.freeze({ kotlin: 78, java: 62, python: 71, cpp: 54 });
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_SOURCE_BYTES = 1024 * 1024;
const FIELDS = 'token,status,stdout,stderr,compile_output,time,memory';
const PUBLIC_NEERC_V1_DIGEST = '21e3a3472916f1747ca2b0bd694f40aad7e5c71e1f526e40aec2aadffc6e0359';
const PUBLIC_NERC_ARCHIVE = /^https:\/\/(?:neerc\.ifmo\.ru|nerc\.icpc\.global)\/(?:archive|past)\//;

export const SUPPORTED_REMOTE_LANGUAGES = Object.keys(LANGUAGES);
export class JudgeUnavailable extends Error {}

function config(env, prefix) {
  const key = env[prefix + 'API_KEY']?.trim();
  let url;
  try {
    url = new URL(env[prefix + 'URL']);
  } catch {
    throw new JudgeUnavailable('Isolated judge URL is not configured.');
  }
  if (!key || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new JudgeUnavailable('Isolated judge requires a valid HTTPS URL and API key.');
  }
  const rapidHost = env[prefix + 'RAPIDAPI_HOST']?.trim();
  if (rapidHost && rapidHost !== url.host) {
    throw new JudgeUnavailable('Configured RapidAPI host does not match the judge URL.');
  }
  return {
    url: url.href.replace(/\/$/, ''),
    headers: rapidHost
      ? { 'X-RapidAPI-Host': rapidHost, 'X-RapidAPI-Key': key }
      : { 'X-Auth-Token': key },
    rapidHost,
    origin: url.origin,
    prefix,
  };
}

function gymConfig(env, manifest, archiveDigest) {
  const mode = env.HDD_GYM_JUDGE_MODE;
  if (mode === 'dedicated') {
    const remote = config(env, 'JUDGE0_GYM_');
    const samples = config(env, 'JUDGE0_');
    if (remote.rapidHost || remote.origin === samples.origin ||
        new URL(remote.origin).hostname.endsWith('.rapidapi.com')) {
      throw new JudgeUnavailable('Gym dedicated mode requires a separate private judge origin.');
    }
    return remote;
  }
  if (mode === 'public-neerc-v1' && archiveDigest === PUBLIC_NEERC_V1_DIGEST &&
      PUBLIC_NERC_ARCHIVE.test(manifest?.sourceUrl ?? '')) {
    return config(env, 'JUDGE0_');
  }
  throw new JudgeUnavailable('Full Gym judging is not configured for this dataset.');
}

function runtimeId(env, remote, language) {
  if (!SUPPORTED_REMOTE_LANGUAGES.includes(language)) throw new TypeError('Unsupported language.');
  const setting = language.toUpperCase() + '_LANGUAGE_ID';
  const value = env[remote.prefix + setting] ?? env['JUDGE0_' + setting] ?? LANGUAGES[language];
  if (!/^[1-9]\d{0,3}$/.test(String(value))) {
    throw new JudgeUnavailable('Isolated judge runtime ID is invalid.');
  }
  return Number(value);
}

function bounded(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

async function parseResponse(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new JudgeUnavailable('Isolated judge response is missing.');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new JudgeUnavailable('Isolated judge response exceeded the size limit.');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new JudgeUnavailable('Isolated judge returned an invalid response.');
  } finally {
    reader.releaseLock();
  }
}

async function request(remote, fetchImpl, suffix, signal, method = 'GET', body) {
  let response;
  try {
    response = await fetchImpl(remote.url + suffix, {
      method,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...remote.headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new JudgeUnavailable('Could not reach isolated judge.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new JudgeUnavailable('Isolated judge HTTP ' + response.status + '.');
  }
  return parseResponse(response);
}

function decoded(field) {
  return typeof field === 'string' ? Buffer.from(field, 'base64').toString('utf8') : null;
}

export async function createRemoteProgram(language, code, options = {}) {
  const {
    env = process.env,
    fetchImpl = globalThis.fetch,
    pollWait = sleep,
    signal = AbortSignal.timeout(60_000),
    gymManifest,
    archiveDigest,
  } = options;
  // Resolve configuration before reading provider data or expanding Kotlin.
  const remote = gymManifest ? gymConfig(env, gymManifest, archiveDigest) : config(env, 'JUDGE0_');
  const languageId = runtimeId(env, remote, language);
  const expanded = language === 'kotlin' ? await expandKotlinLibrary(code) : code;
  if (Buffer.byteLength(expanded) > MAX_SOURCE_BYTES) {
    throw new JudgeUnavailable('Submission exceeds the isolated judge size limit.');
  }
  const source = Buffer.from(expanded).toString('base64');

  return async function runCases(inputs, limits) {
    signal.throwIfAborted();
    if (!inputs.length || inputs.length > 20 || inputs.some(x => Buffer.byteLength(x) > MAX_INPUT_BYTES)) {
      throw new JudgeUnavailable('Test batch exceeds isolated judge limits.');
    }
    const cpu = bounded(limits.cpu_time_limit, 5, 0.1, LIMITS.MAX_CPU_SECONDS);
    const memory = bounded(limits.memory_limit, 256_000, 16_384, LIMITS.MAX_MEMORY_KB);
    const submissions = inputs.map(stdin => ({
      language_id: languageId,
      source_code: source,
      stdin: Buffer.from(stdin).toString('base64'),
      enable_network: false,
      cpu_time_limit: cpu,
      wall_time_limit: Math.min(cpu + 5, 15),
      memory_limit: memory,
      max_processes_and_or_threads: 64,
      max_file_size: 1024,
      number_of_runs: 1,
    }));
    const result = await request(remote, fetchImpl, '/submissions/batch?base64_encoded=true', signal, 'POST', { submissions });
    const tokens = Array.isArray(result) ? result.map(item => item?.token) : [];
    if (tokens.length !== inputs.length || new Set(tokens).size !== tokens.length ||
        tokens.some(token => typeof token !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(token))) {
      throw new JudgeUnavailable('Isolated judge rejected one or more submissions.');
    }

    const query = new URLSearchParams({ tokens: tokens.join(','), base64_encoded: 'true', fields: FIELDS });
    while (!signal.aborted) {
      await pollWait(1500, undefined, { signal });
      const { submissions: results } = await request(remote, fetchImpl, '/submissions/batch?' + query, signal);
      if (!Array.isArray(results) || results.length !== tokens.length) {
        throw new JudgeUnavailable('Isolated judge returned an incomplete result batch.');
      }
      const byToken = new Map(results.map(item => [item?.token, item]));
      const ordered = tokens.map(token => byToken.get(token));
      if (ordered.some(result => !Number.isInteger(result?.status?.id) || result.status.id < 1)) {
        throw new JudgeUnavailable('Isolated judge returned an invalid result batch.');
      }
      if (ordered.every(result => result.status.id >= 3)) {
        return ordered.map(result => ({
          status: result.status,
          stdout: decoded(result.stdout),
          stderr: decoded(result.stderr),
          compile_output: decoded(result.compile_output),
          time: result.time ?? null,
          memory: result.memory ?? null,
        }));
      }
    }
    throw new JudgeUnavailable('Isolated judge did not finish in time.');
  };
}

export async function runRemoteSamples(language, code, samples, limits, options) {
  const run = await createRemoteProgram(language, code, options);
  const results = await run(samples.map(sample => sample.input), limits);
  return results.map((result, index) => ({
    sample: index + 1,
    expected: samples[index].output,
    ...mapJudge0Result(result, samples[index].output),
    time: result.time,
    memory: result.memory,
  }));
}
