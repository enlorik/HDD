/**
 * Self-hosted Kotlin sample runner — compiles and runs user Kotlin code
 * directly via `kotlinc`/`java`, without depending on a third-party
 * execution API (Judge0/RapidAPI). Built because the RapidAPI Judge0
 * subscription backing this app stopped working (403 "not subscribed"),
 * and self-hosting Judge0 itself is blocked on Railway: Judge0 requires
 * the `isolate` sandbox, which needs --privileged Docker mode, and
 * Railway does not allow privileged containers.
 *
 * This is NOT a hardened multi-tenant sandbox (no cgroups/namespaces).
 * That's an intentional scope decision: this app has exactly one user
 * (its own owner) running their own code, so the real threat model is
 * "an accidental infinite loop or runaway output shouldn't wedge the
 * server" - not "a malicious stranger escaping the sandbox." A wall-clock
 * timeout that force-kills the process, an output-size cap, and running
 * each submission in its own disposable temp directory cover that.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { expandKotlinLibrary } from './kotlinLibrary.js';
import { outputsMatch } from './outputNormalize.js';

const COMPILE_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 1_000_000; // 1 MB cap on stdout/stderr, same ballpark as Judge0's own ceilings

function kotlincBin() {
  return process.env.KOTLINC_BIN || 'kotlinc';
}

export function javaBin() {
  return process.env.JAVA_BIN || 'java';
}

/**
 * Run a command with a hard wall-clock timeout that SIGKILLs the process
 * (and its children) if it doesn't finish in time, and a maxBuffer-style
 * cap on collected output so a runaway println loop can't exhaust memory.
 */
export function runWithTimeout(command, args, { cwd, input, timeoutMs, env }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: env ?? process.env });

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;

    const killer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    const cap = (chunk, acc) => {
      if (truncated) return acc;
      const next = acc + chunk;
      if (next.length > MAX_OUTPUT_BYTES) {
        truncated = true;
        child.kill('SIGKILL');
        return next.slice(0, MAX_OUTPUT_BYTES);
      }
      return next;
    };

    child.stdout.on('data', (chunk) => { stdout = cap(chunk.toString(), stdout); });
    child.stderr.on('data', (chunk) => { stderr = cap(chunk.toString(), stderr); });

    child.on('error', (err) => {
      clearTimeout(killer);
      resolve({ code: null, stdout, stderr: `${stderr}\n${err.message}`, timedOut, truncated });
    });

    child.on('close', (code) => {
      clearTimeout(killer);
      resolve({ code, stdout, stderr, timedOut, truncated });
    });

    if (input != null) {
      child.stdin.write(input);
    }
    child.stdin.end();
  });
}

/**
 * Compile user Kotlin code to a jar in a fresh disposable temp dir.
 * Shared by the sample runner below and the Gym full-test runner, which
 * both need "compile once, run the same jar against many inputs."
 *
 * Returns { workDir, jarPath, compileError, compileTimedOut } -
 * compileError is a ready-to-display message (compilation failure or
 * compile timeout) or null on success. compileTimedOut distinguishes "the
 * compiler itself hung" (internal_error) from "the compiler ran and
 * rejected the code" (compilation_error) - callers map these to different
 * result statuses, matching the pre-refactor behavior. Caller owns workDir
 * and must rm() it when done.
 */
export async function compileKotlin(code) {
  const sourceCode = await expandKotlinLibrary(code);
  const workDir = await mkdtemp(path.join(tmpdir(), 'hdd-kotlin-'));
  const sourcePath = path.join(workDir, 'Main.kt');
  const jarPath = path.join(workDir, 'main.jar');

  await writeFile(sourcePath, sourceCode, 'utf-8');

  const compile = await runWithTimeout(
    kotlincBin(),
    [sourcePath, '-include-runtime', '-d', jarPath],
    { cwd: workDir, timeoutMs: COMPILE_TIMEOUT_MS }
  );

  if (compile.timedOut) {
    return { workDir, jarPath: null, compileError: 'Compilation timed out.', compileTimedOut: true };
  }
  if (compile.code !== 0) {
    return {
      workDir,
      jarPath: null,
      compileError: compile.stderr || compile.stdout || 'Compilation failed.',
      compileTimedOut: false,
    };
  }
  return { workDir, jarPath, compileError: null, compileTimedOut: false };
}

/**
 * Run each sample's stdin through an already-compiled/interpretable
 * program, sequentially - this is a single-user-per-submission app with
 * at most a handful of samples per problem, so there's no need for the
 * complexity of a worker pool. Shared between the Kotlin-only entry point
 * below and languageRunners.js's multi-language one, so every language
 * gets identical sample-execution semantics (same timeout math, same
 * result shape) for free - this loop doesn't care what produced
 * runCommand/runArgs.
 */
export async function runSamplesAgainstBinary(runCommand, runArgs, workDir, samples, cpu_time_limit) {
  const results = [];
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    const runTimeoutMs = Math.max(1000, Math.round(cpu_time_limit * 1000)) + 2000; // headroom for JVM/interpreter startup
    const startedAt = Date.now();
    const run = await runWithTimeout(
      runCommand,
      runArgs,
      { cwd: workDir, input: sample.input, timeoutMs: runTimeoutMs }
    );
    const elapsedSeconds = (Date.now() - startedAt) / 1000;

    if (run.timedOut) {
      results.push({
        sample: i + 1,
        status: 'time_limit',
        matches: false,
        stdout: run.stdout || null,
        expected: sample.output,
        stderr: run.stderr || null,
        compileOutput: null,
        time: elapsedSeconds,
        memory: null,
      });
      continue;
    }

    if (run.code !== 0) {
      results.push({
        sample: i + 1,
        status: 'runtime_error',
        matches: false,
        stdout: run.stdout || null,
        expected: sample.output,
        stderr: run.stderr || null,
        compileOutput: null,
        time: elapsedSeconds,
        memory: null,
      });
      continue;
    }

    const matches = outputsMatch(run.stdout ?? '', sample.output);
    results.push({
      sample: i + 1,
      status: matches ? 'matches' : 'mismatch',
      matches,
      stdout: run.stdout,
      expected: sample.output,
      stderr: run.stderr || null,
      compileOutput: null,
      time: elapsedSeconds,
      memory: null,
    });
  }
  return results;
}

/**
 * Compile + run user Kotlin code against each sample's stdin, comparing
 * actual vs. expected stdout per sample. Returns the same shape the
 * Judge0-backed runKotlinSamples() returns, so server.js and the frontend
 * don't need to know which backend produced it.
 */
export async function runKotlinSamplesLocal(code, samples, { cpu_time_limit }) {
  const { workDir, jarPath, compileError, compileTimedOut } = await compileKotlin(code);

  try {
    if (compileError) {
      return samples.map((s, i) => ({
        sample: i + 1,
        status: compileTimedOut ? 'internal_error' : 'compilation_error',
        matches: false,
        stdout: null,
        expected: s.output,
        stderr: null,
        compileOutput: compileError,
        time: null,
        memory: null,
      }));
    }

    return await runSamplesAgainstBinary(javaBin(), ['-jar', jarPath], workDir, samples, cpu_time_limit);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
