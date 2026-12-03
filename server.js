/**
 * Production server for Railway deployment.
 *
 * Serves the built Vite SPA from the `dist` directory and provides a
 * server-side proxy for the Codeforces API to avoid browser CORS
 * restrictions.
 */

import express from 'express';
import fs from 'fs';
import https from 'https';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseCFProblemStatement } from './cfStatementParser.js';
import { listGymProblems, runGymProblem } from './gymRunner.js';
import { parseLimits } from './judge0.js';
import { JudgeUnavailable, runRemoteSamples, SUPPORTED_REMOTE_LANGUAGES } from './judge0Remote.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// Trust the first proxy (Railway's load balancer) so req.ip reflects the real client IP.
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;
const DIST_DIR = path.join(__dirname, 'dist');
const CF_BASE = 'codeforces.com';

// Pre-load index.html once at startup so the SPA fallback route
// does not perform a file-system read on every request.
const INDEX_HTML = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf-8');

// ---------------------------------------------------------------------------
// Simple in-memory rate limiter factory.
// ---------------------------------------------------------------------------
function makeRateLimiter(windowMs, max) {
  const map = new Map();
  return function rateLimit(req, res, next) {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = map.get(ip);

    if (!entry || now > entry.resetAt) {
      map.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (entry.count >= max) {
      return res.status(429).json({ error: 'Too many requests – please wait a moment and try again.' });
    }

    entry.count += 1;
    return next();
  };
}

// Proxy endpoints: 60 requests/minute per IP
const rateLimit = makeRateLimiter(60_000, 60);

// Code execution: much stricter — 10 runs/minute per IP
const runRateLimit = makeRateLimiter(60_000, 10);

// Bound public load on the remote judge as well as requests per IP.
const gymRunRateLimit = makeRateLimiter(60_000, 2);
const MAX_CONCURRENT_SAMPLE_RUNS = 3;
const MAX_CONCURRENT_GYM_RUNS = 2;
let activeSampleRuns = 0;
let activeGymRuns = 0;

function requestDeadline(res, timeoutMs) {
  const close = new AbortController();
  res.once('close', () => close.abort());
  return AbortSignal.any([close.signal, AbortSignal.timeout(timeoutMs)]);
}

function judgeFailure(res, error) {
  if (res.destroyed) return;
  if (error.name === 'TimeoutError') {
    return res.status(504).json({ error: 'The isolated judge did not finish in time. Please try again.' });
  }
  if (error instanceof JudgeUnavailable || error.name === 'AbortError') {
    return res.status(503).json({ error: 'The isolated judge is unavailable. Please try again later.' });
  }
  console.error('[judge] Request failed:', error.name);
  return res.status(502).json({ error: 'Failed to judge the submission. Please try again.' });
}

// ---------------------------------------------------------------------------
// Serve static assets produced by `npm run build`
// ---------------------------------------------------------------------------
app.use(express.static(DIST_DIR));
app.use(express.json({ limit: '256kb' }));

// ---------------------------------------------------------------------------
// Run samples in any supported language: POST /api/run/samples
// Only forwards the submitted source and sample inputs to the isolated judge.
// Expected results are never sent; matching stays in HDD.
// ---------------------------------------------------------------------------
app.post('/api/run/samples', runRateLimit, async (req, res) => {
  const { code, language, samples, timeLimit, memoryLimit } = req.body ?? {};

  if (typeof code !== 'string') {
    return res.status(400).json({ error: 'code must be a string.' });
  }
  if (code.length > 100_000) {
    return res.status(400).json({ error: 'code exceeds maximum allowed size.' });
  }
  if (!SUPPORTED_REMOTE_LANGUAGES.includes(language)) {
    return res.status(400).json({ error: `language must be one of: ${SUPPORTED_REMOTE_LANGUAGES.join(', ')}` });
  }
  if (!Array.isArray(samples)) {
    return res.status(400).json({ error: 'samples must be an array.' });
  }
  if (samples.length === 0) {
    return res.status(400).json({ error: 'samples must not be empty.' });
  }
  if (samples.length > 20) {
    return res.status(400).json({ error: 'samples must contain at most 20 entries.' });
  }
  for (const s of samples) {
    if (typeof s?.input !== 'string' || typeof s?.output !== 'string') {
      return res.status(400).json({ error: 'each sample must have string input and output fields.' });
    }
    if (s.input.length > 100_000) {
      return res.status(400).json({ error: 'sample input exceeds maximum allowed size.' });
    }
  }

  if (activeSampleRuns >= MAX_CONCURRENT_SAMPLE_RUNS) {
    return res.status(429).json({ error: 'The judge is busy. Please try again in a moment.' });
  }
  const limits = parseLimits(timeLimit, memoryLimit);
  activeSampleRuns++;
  try {
    const results = await runRemoteSamples(language, code, samples, limits, { signal: requestDeadline(res, 60_000) });
    return res.json({ results });
  } catch (error) {
    return judgeFailure(res, error);
  } finally {
    activeSampleRuns--;
  }
});

// ---------------------------------------------------------------------------
// Gym problem list: GET /api/gym/problems
// Returns public metadata for each curated Gym problem with real, full test
// data ingested under gymData/ - see docs/codeforces-full-test-access-research.md
// for how each one was sourced.
// ---------------------------------------------------------------------------
app.get('/api/gym/problems', rateLimit, async (_req, res) => {
  try {
    const problems = await listGymProblems();
    return res.json({ problems });
  } catch (err) {
    console.error('[gym] Failed to list gym problems:', err.message);
    return res.status(500).json({ error: 'Failed to load gym problem list.' });
  }
});

// ---------------------------------------------------------------------------
// Run against a Gym problem's real full test set: POST /api/run/gym/:gymId
// Accepts { code, language }. Reports only the Gym verdict, not hidden I/O.
// ---------------------------------------------------------------------------
app.post('/api/run/gym/:gymId', gymRunRateLimit, async (req, res) => {
  const { gymId } = req.params;
  const { code, language } = req.body ?? {};

  if (typeof code !== 'string') {
    return res.status(400).json({ error: 'code must be a string.' });
  }
  if (code.length > 100_000) {
    return res.status(400).json({ error: 'code exceeds maximum allowed size.' });
  }
  if (!SUPPORTED_REMOTE_LANGUAGES.includes(language)) {
    return res.status(400).json({ error: `language must be one of: ${SUPPORTED_REMOTE_LANGUAGES.join(', ')}` });
  }
  if (!/^[a-z0-9-]+$/.test(gymId)) {
    return res.status(400).json({ error: 'Invalid gym problem id.' });
  }

  if (activeGymRuns >= MAX_CONCURRENT_GYM_RUNS) {
    return res.status(429).json({ error: 'Server is busy running other submissions — please try again in a moment.' });
  }

  activeGymRuns += 1;
  try {
    const result = await runGymProblem(code, gymId, language, { signal: requestDeadline(res, 240_000) });
    return res.json(result);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return res.status(404).json({ error: 'Unknown gym problem.' });
    }
    return judgeFailure(res, err);
  } finally {
    activeGymRuns -= 1;
  }
});

// ---------------------------------------------------------------------------
// Problem statement: GET /api/cf/problem/:contestId/:index/statement
// Fetches the Codeforces problem page server-side, parses it with cheerio,
// and returns structured plain-text fields – no raw HTML is forwarded.
// ---------------------------------------------------------------------------
app.get('/api/cf/problem/:contestId/:index/statement', rateLimit, (req, res) => {
  const { contestId, index } = req.params;

  if (!/^\d+$/.test(contestId)) {
    return res.status(400).json({ error: 'Invalid contestId: must be numeric.' });
  }
  if (!/^[a-zA-Z0-9]+$/.test(index)) {
    return res.status(400).json({ error: 'Invalid index: must be alphanumeric (e.g. A, B, C1).' });
  }

  const cfPath = `/problemset/problem/${contestId}/${index}`;
  const options = {
    hostname: CF_BASE,
    path: cfPath,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; HDD-App/1.0)',
      Accept: 'text/html',
    },
  };

  let rawHtml = '';

  const request = https.get(options, (cfRes) => {
    if (cfRes.statusCode !== 200) {
      res.status(502).json({ error: `Codeforces returned HTTP ${cfRes.statusCode}` });
      cfRes.resume();
      return;
    }

    cfRes.setEncoding('utf-8');
    cfRes.on('data', chunk => { rawHtml += chunk; });
    cfRes.on('end', () => {
      const parsed = parseCFProblemStatement(rawHtml);
      if (!parsed) {
        return res.status(404).json({ error: 'Problem statement not found on Codeforces page.' });
      }
      res.json(parsed);
    });
  });

  request.on('error', (err) => {
    console.error('[statement] Codeforces request failed:', err.message);
    res.status(502).json({ error: 'Failed to reach Codeforces.' });
  });

  request.setTimeout(15000, () => {
    request.destroy();
    if (!res.headersSent) {
      res.status(504).json({ error: 'Codeforces request timed out.' });
    } else {
      res.end();
    }
  });
});

// ---------------------------------------------------------------------------
// Proxy: GET /api/cf/:method
// Proxies requests to the Codeforces API (https://codeforces.com/api/:method)
// with whatever query string was passed.  Validates the method name to
// contain only alphanumeric characters and dots to prevent SSRF attacks.
// ---------------------------------------------------------------------------
app.get('/api/cf/:method', rateLimit, (req, res) => {
  const { method } = req.params;

  // Only allow safe method names (e.g. "user.info", "problemset.problems").
  if (!/^[a-zA-Z0-9.]+$/.test(method)) {
    return res.status(400).json({ error: 'Invalid method name.' });
  }

  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const cfPath = `/api/${method}${qs}`;
  const options = {
    hostname: CF_BASE,
    path: cfPath,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; HDD-App/1.0)',
      Accept: 'application/json',
    },
  };

  const request = https.get(options, (cfRes) => {
    if (cfRes.statusCode !== 200) {
      res.status(502).json({ error: `Codeforces returned HTTP ${cfRes.statusCode}` });
      cfRes.resume();
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    cfRes.pipe(res);
  });

  request.on('error', (err) => {
    console.error('[proxy] Codeforces request failed:', err.message);
    res.status(502).json({ error: 'Failed to reach Codeforces.' });
  });

  request.setTimeout(15000, () => {
    request.destroy();
    if (!res.headersSent) {
      res.status(504).json({ error: 'Codeforces request timed out.' });
    } else {
      res.end();
    }
  });
});

// ---------------------------------------------------------------------------
// SPA fallback – serve pre-loaded index.html for all unmatched routes so
// that client-side routing (react-router-dom) works on hard refresh / URL.
// ---------------------------------------------------------------------------
app.get('/{*splat}', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(INDEX_HTML);
});

app.listen(PORT, () => {
  console.log(`[server] Listening on port ${PORT}`);
});
