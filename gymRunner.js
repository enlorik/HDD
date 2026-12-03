// Gym judges the original official test suite, not the sample set.
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createRemoteProgram, JudgeUnavailable } from './judge0Remote.js';
import { javaBin, runWithTimeout } from './localKotlinRunner.js';
import { outputsMatch } from './outputNormalize.js';

const CHECKER_TIMEOUT_MS = 10_000;
const CASE_BATCH_SIZE = 8;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GYM_DATA_ROOT = path.join(__dirname, 'gymData');

const GYM_ID_PATTERN = /^[a-z0-9-]+$/;

export async function loadGymManifest(gymId, dataRoot = GYM_DATA_ROOT) {
  if (!GYM_ID_PATTERN.test(gymId)) {
    throw new Error('Invalid gym problem id.');
  }
  const manifestPath = path.join(dataRoot, gymId, 'meta.json');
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
      problems.push(publicGymProblem(manifest));
    } catch {
      // Skip directories without a valid meta.json.
    }
  }
  return problems;
}

export function publicGymProblem(manifest) {
  // Explicit allowlist: never send archive paths, raw inputs, or reference outputs.
  const { id, title, letter, contestName, gymUrl, timeLimitSeconds, memoryLimitBytes, testCount } = manifest;
  return { id, title, letter, contestName, gymUrl, timeLimitSeconds, memoryLimitBytes, testCount };
}

function testFileName(pattern, n) {
  const width = pattern.split('#').length - 1;
  return String(n).padStart(width, '0');
}

/**
 * Invoke a real testlib checker jar (the same checker the original contest
 * used) rather than a plain string comparison - needed for any problem
 * where multiple outputs can be valid (special judge), which plain exact
 * match can't grade correctly. Contract confirmed empirically against the
 * Journey problem's own Check.jar before relying on it:
 *   java -jar <checker> <input-file> <participant-output-file> <answer-file>
 * exit 0 = accepted, non-zero = rejected; stdout carries a human-readable
 * verdict message either way.
 */
async function runTestlibChecker(checkerJarPath, inputPath, answerPath, participantOutput, workDir) {
  const outputPath = path.join(workDir, 'participant_output.txt');
  await writeFile(outputPath, participantOutput, 'utf-8');
  const result = await runWithTimeout(
    javaBin(),
    ['-jar', checkerJarPath, inputPath, outputPath, answerPath],
    { cwd: workDir, timeoutMs: CHECKER_TIMEOUT_MS, env: { PATH: process.env.PATH, LANG: 'C' } },
  );
  if (result.timedOut || result.code === null) throw new JudgeUnavailable('Gym checker did not finish.');
  return result.code === 0;
}


export function gymSummary(gymId, total, passedCount, failure) {
  return {
    gymId, total, passedCount,
    status: failure === 'compilation_error' ? failure : 'done',
    failedTest: failure && failure !== 'compilation_error'
      ? { index: passedCount + 1, status: failure }
      : null,
  };
}

export async function runGymProblem(code, gymId, language, options = {}) {
  const {
    dataRoot = GYM_DATA_ROOT, runProgram = createRemoteProgram,
    runChecker = runTestlibChecker, signal = AbortSignal.timeout(240_000),
    ...remoteOptions
  } = options;
  const manifest = await loadGymManifest(gymId, dataRoot);
  if (!Number.isSafeInteger(manifest.testCount) || manifest.testCount < 1) {
    throw new JudgeUnavailable('Gym test suite is unavailable.');
  }
  const problemDir = path.join(dataRoot, gymId, manifest.testDir);
  const checkerPath = manifest.checkerJar ? path.join(dataRoot, gymId, manifest.checkerJar) : null;
  const archiveDigest = await readFile(path.join(dataRoot, '.archive-sha256'), 'utf8')
    .then(value => value.trim(), () => null);
  const run = await runProgram(language, code, { ...remoteOptions, signal, gymManifest: manifest, archiveDigest });
  const workDir = checkerPath ? await mkdtemp(path.join(tmpdir(), 'hdd-checker-')) : null;
  const limits = {
    cpu_time_limit: manifest.timeLimitSeconds,
    memory_limit: Math.round(manifest.memoryLimitBytes / 1024),
  };

  try {
    let count = 0;
    while (count < manifest.testCount) {
      signal.throwIfAborted();
      // Judge the first case alone to catch compilation errors before spending on the rest.
      const last = Math.min(manifest.testCount, count + (count === 0 ? 1 : CASE_BATCH_SIZE));
      const paths = [];
      for (let i = count + 1; i <= last; i++) {
        paths.push(path.join(problemDir, testFileName(manifest.testNamePattern, i)));
      }
      const inputs = await Promise.all(paths.map(file => readFile(file, 'utf8')));
      const outcomes = await run(inputs, limits);
      for (let i = 0; i < paths.length; i++) {
        signal.throwIfAborted();
        const result = outcomes[i];
        const id = result?.status?.id;
        if (id === 6) return gymSummary(gymId, manifest.testCount, count, 'compilation_error');
        if (id === 5) return gymSummary(gymId, manifest.testCount, count, 'time_limit');
        if (id >= 7 && id <= 12) return gymSummary(gymId, manifest.testCount, count, 'runtime_error');
        if (id !== 3 && id !== 4) throw new JudgeUnavailable('Isolated judge could not judge the Gym test.');
        const answerPath = paths[i] + '.a';
        const passed = checkerPath
          ? await runChecker(checkerPath, paths[i], answerPath, result.stdout ?? '', workDir)
          : outputsMatch(result.stdout ?? '', await readFile(answerPath, 'utf8'));
        if (!passed) return gymSummary(gymId, manifest.testCount, count, 'mismatch');
        count++;
      }
    }
    return gymSummary(gymId, manifest.testCount, count);
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
