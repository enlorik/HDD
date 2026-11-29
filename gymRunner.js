/**
 * Runs a user's Kotlin solution against a Gym problem's real, full test
 * set (not just public samples) — test data pre-ingested on disk under
 * gymData/<gymId>/, sourced from the original contest organizer's own
 * published training archive (see docs/codeforces-full-test-access-research.md
 * for how each problem here was sourced and verified).
 *
 * Unlike runKotlinSamplesLocal (which always runs every sample and shows
 * every result), this stops at the first failing test - same behavior as
 * a real judge - both because that's the expected mental model for "real
 * testing" and because some Gym problems have 100+ tests; running all of
 * them for an obviously-wrong solution would waste the box's CPU budget
 * for no benefit to the user.
 */

import { readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileKotlin, javaBin, runWithTimeout } from './localKotlinRunner.js';
import { outputsMatch } from './outputNormalize.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GYM_DATA_ROOT = path.join(__dirname, 'gymData');

const GYM_ID_PATTERN = /^[a-z0-9-]+$/;

export async function loadGymManifest(gymId) {
  if (!GYM_ID_PATTERN.test(gymId)) {
    throw new Error('Invalid gym problem id.');
  }
  const manifestPath = path.join(GYM_DATA_ROOT, gymId, 'meta.json');
  const raw = await readFile(manifestPath, 'utf-8');
  return JSON.parse(raw);
}

export async function listGymProblems() {
  const entries = await readdir(GYM_DATA_ROOT, { withFileTypes: true });
  const problems = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const manifest = await loadGymManifest(entry.name);
      problems.push(manifest);
    } catch {
      // Skip directories without a valid meta.json.
    }
  }
  return problems;
}

function testFileName(pattern, n) {
  const width = pattern.split('#').length - 1;
  return String(n).padStart(width, '0');
}

/**
 * Compile once, then run the compiled jar against each test in order,
 * stopping at the first mismatch/runtime error/time limit - mirroring a
 * real judge's "Wrong answer on test N" behavior.
 */
export async function runGymProblem(code, gymId) {
  const manifest = await loadGymManifest(gymId);
  const { workDir, jarPath, compileError, compileTimedOut } = await compileKotlin(code);

  try {
    if (compileError) {
      return {
        gymId,
        total: manifest.testCount,
        passedCount: 0,
        status: compileTimedOut ? 'internal_error' : 'compilation_error',
        compileOutput: compileError,
        failedTest: null,
      };
    }

    const problemDir = path.join(GYM_DATA_ROOT, gymId, manifest.testDir);
    const timeoutMs = Math.max(1000, Math.round(manifest.timeLimitSeconds * 1000)) + 2000;

    for (let i = 1; i <= manifest.testCount; i++) {
      const name = testFileName(manifest.testNamePattern, i);
      const [input, expected] = await Promise.all([
        readFile(path.join(problemDir, name), 'utf-8'),
        readFile(path.join(problemDir, `${name}.a`), 'utf-8'),
      ]);

      const startedAt = Date.now();
      const run = await runWithTimeout(
        javaBin(),
        ['-jar', jarPath],
        { cwd: workDir, input, timeoutMs },
      );
      const elapsedSeconds = (Date.now() - startedAt) / 1000;

      if (run.timedOut) {
        return {
          gymId,
          total: manifest.testCount,
          passedCount: i - 1,
          status: 'done',
          compileOutput: null,
          failedTest: {
            index: i,
            status: 'time_limit',
            stdout: run.stdout || null,
            expected,
            stderr: run.stderr || null,
            time: elapsedSeconds,
          },
        };
      }

      if (run.code !== 0) {
        return {
          gymId,
          total: manifest.testCount,
          passedCount: i - 1,
          status: 'done',
          compileOutput: null,
          failedTest: {
            index: i,
            status: 'runtime_error',
            stdout: run.stdout || null,
            expected,
            stderr: run.stderr || null,
            time: elapsedSeconds,
          },
        };
      }

      if (!outputsMatch(run.stdout ?? '', expected)) {
        return {
          gymId,
          total: manifest.testCount,
          passedCount: i - 1,
          status: 'done',
          compileOutput: null,
          failedTest: {
            index: i,
            status: 'mismatch',
            stdout: run.stdout,
            expected,
            stderr: run.stderr || null,
            time: elapsedSeconds,
          },
        };
      }
    }

    return {
      gymId,
      total: manifest.testCount,
      passedCount: manifest.testCount,
      status: 'done',
      compileOutput: null,
      failedTest: null,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
