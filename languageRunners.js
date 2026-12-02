/**
 * Multi-language compile/run dispatch, generalizing the original
 * Kotlin-only pattern in localKotlinRunner.js to java/python/cpp.
 *
 * Kotlin itself is deliberately untouched here - this module delegates
 * straight to the already-verified compileKotlin()/javaBin() from
 * localKotlinRunner.js for that case, so adding new languages carries
 * zero risk to the existing, tested Kotlin path. The "run each sample"
 * loop (runSamplesAgainstBinary) is shared from the same module, so every
 * language gets identical execution semantics (timeouts, output caps,
 * result shape) for free.
 *
 * Same threat model as localKotlinRunner.js: single trusted operator, no
 * privilege-escalation sandbox (Railway blocks the privileged containers
 * `isolate`-style sandboxing needs) - just a wall-clock timeout, an
 * output-size cap, and a disposable per-run temp directory.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {
  compileKotlin, javaBin, runSamplesAgainstBinary, runWithTimeout,
} from './localKotlinRunner.js';

const COMPILE_TIMEOUT_MS = 60_000;

export const SUPPORTED_LANGUAGES = ['kotlin', 'java', 'python', 'cpp'];

export function isSupportedLanguage(language) {
  return SUPPORTED_LANGUAGES.includes(language);
}

function javacBin() {
  return process.env.JAVAC_BIN || 'javac';
}

function pythonBin() {
  return process.env.PYTHON_BIN || 'python3';
}

function gppBin() {
  return process.env.GPP_BIN || 'g++';
}

async function compileJavaProgram(code) {
  const workDir = await mkdtemp(path.join(tmpdir(), 'hdd-java-'));
  // The public class must be named Main - same fixed-entry-class convention
  // most online judges use for Java, and it's what makes `javac Main.java`
  // (rather than scanning for whatever class happens to be public) work.
  const sourcePath = path.join(workDir, 'Main.java');
  await writeFile(sourcePath, code, 'utf-8');

  const compile = await runWithTimeout(
    javacBin(),
    [sourcePath],
    { cwd: workDir, timeoutMs: COMPILE_TIMEOUT_MS },
  );

  if (compile.timedOut) {
    return { workDir, runCommand: null, runArgs: null, compileError: 'Compilation timed out.', compileTimedOut: true };
  }
  if (compile.code !== 0) {
    return {
      workDir,
      runCommand: null,
      runArgs: null,
      compileError: compile.stderr || compile.stdout || 'Compilation failed.',
      compileTimedOut: false,
    };
  }
  return { workDir, runCommand: javaBin(), runArgs: ['-cp', workDir, 'Main'], compileError: null, compileTimedOut: false };
}

async function compilePythonProgram(code) {
  const workDir = await mkdtemp(path.join(tmpdir(), 'hdd-python-'));
  const sourcePath = path.join(workDir, 'main.py');
  await writeFile(sourcePath, code, 'utf-8');

  // Python is interpreted - there's no real "compile" step. Still run a
  // real syntax-check pass first (py_compile) so a syntax error surfaces
  // as an honest compilation_error instead of a confusing runtime_error
  // on the very first sample.
  const check = await runWithTimeout(
    pythonBin(),
    ['-m', 'py_compile', sourcePath],
    { cwd: workDir, timeoutMs: COMPILE_TIMEOUT_MS },
  );

  if (check.timedOut) {
    return { workDir, runCommand: null, runArgs: null, compileError: 'Compilation timed out.', compileTimedOut: true };
  }
  if (check.code !== 0) {
    return {
      workDir,
      runCommand: null,
      runArgs: null,
      compileError: check.stderr || check.stdout || 'Compilation failed.',
      compileTimedOut: false,
    };
  }
  return { workDir, runCommand: pythonBin(), runArgs: [sourcePath], compileError: null, compileTimedOut: false };
}

async function compileCppProgram(code) {
  const workDir = await mkdtemp(path.join(tmpdir(), 'hdd-cpp-'));
  const sourcePath = path.join(workDir, 'main.cpp');
  const binaryPath = path.join(workDir, 'main');
  await writeFile(sourcePath, code, 'utf-8');

  const compile = await runWithTimeout(
    gppBin(),
    ['-O2', '-std=c++17', '-o', binaryPath, sourcePath],
    { cwd: workDir, timeoutMs: COMPILE_TIMEOUT_MS },
  );

  if (compile.timedOut) {
    return { workDir, runCommand: null, runArgs: null, compileError: 'Compilation timed out.', compileTimedOut: true };
  }
  if (compile.code !== 0) {
    return {
      workDir,
      runCommand: null,
      runArgs: null,
      compileError: compile.stderr || compile.stdout || 'Compilation failed.',
      compileTimedOut: false,
    };
  }
  return { workDir, runCommand: binaryPath, runArgs: [], compileError: null, compileTimedOut: false };
}

/**
 * Compile user code for the given language into a uniform shape:
 * { workDir, runCommand, runArgs, compileError, compileTimedOut }.
 * runCommand/runArgs describe how to EXECUTE the compiled/interpreted
 * program - callers run it once per sample/test via runSamplesAgainstBinary
 * or their own runWithTimeout call, supplying cwd/input/timeoutMs per
 * invocation, exactly like the original Kotlin-only code did.
 */
export async function compileForLanguage(language, code) {
  switch (language) {
    case 'kotlin': {
      const { workDir, jarPath, compileError, compileTimedOut } = await compileKotlin(code);
      return {
        workDir,
        runCommand: jarPath ? javaBin() : null,
        runArgs: jarPath ? ['-jar', jarPath] : null,
        compileError,
        compileTimedOut,
      };
    }
    case 'java':
      return compileJavaProgram(code);
    case 'python':
      return compilePythonProgram(code);
    case 'cpp':
      return compileCppProgram(code);
    default:
      throw new Error(`Unsupported language: ${language}`);
  }
}

/**
 * Compile + run user code (any supported language) against each sample's
 * stdin. Returns the same result shape runKotlinSamplesLocal always has,
 * so server.js and the frontend don't need to know which language or
 * backend produced it.
 */
export async function runSamplesLocal(code, samples, { cpu_time_limit }, language) {
  if (!isSupportedLanguage(language)) {
    throw new Error(`Unsupported language: ${language}`);
  }

  const { workDir, runCommand, runArgs, compileError, compileTimedOut } = await compileForLanguage(language, code);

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

    return await runSamplesAgainstBinary(runCommand, runArgs, workDir, samples, cpu_time_limit);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
