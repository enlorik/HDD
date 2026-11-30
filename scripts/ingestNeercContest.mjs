#!/usr/bin/env node
/**
 * Ingests problems from an official NEERC (or similarly-structured
 * ICPC regional) test archive into gymData/, ready for gymRunner.js to
 * serve.
 *
 * This is a dev-time/maintenance tool, run manually by a human when
 * adding a new contest - it is NOT part of the deployed app and is not
 * invoked at request time. It shells out to system archive tools
 * (unzip/7z/unrar) since the container format varies by contest year
 * (confirmed during research: some years ship .zip, others .7z/.rar).
 *
 * Usage:
 *   node scripts/ingestNeercContest.mjs \
 *     --archive https://neerc.ifmo.ru/archive/2017/neerc-2017-tests.zip \
 *     --contest-name "NEERC 2017 (Northeastern European Regional Contest)" \
 *     --gym-contest-id 101630 \
 *     --id-prefix neerc-2017 \
 *     [--only J,K] [--force]
 *
 * How a contest's problems are discovered: every contest archive ships a
 * challenge.xml at its root with one <problem-ref> per problem, giving the
 * authoritative letter -> folder-name -> title mapping (confirmed during
 * research - this is more reliable than guessing from solution writeups).
 * Interactive problems (detected via an <interactor> element in that
 * problem's problem.xml) are skipped - this runner has no interactor
 * support, and research flagged these must be excluded from scope.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GYM_DATA_ROOT = path.join(__dirname, '..', 'gymData');
const CACHE_DIR = path.join(__dirname, '.archive-cache');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

function downloadArchive(url) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const filename = createHash('sha1').update(url).digest('hex') + '-' + path.basename(url);
  const dest = path.join(CACHE_DIR, filename);
  if (existsSync(dest)) {
    console.log(`[cache] Using cached archive: ${dest}`);
    return dest;
  }
  console.log(`[download] Fetching ${url} ...`);
  execFileSync('curl', ['-sL', '-o', dest, url], { stdio: 'inherit' });
  if (!existsSync(dest) || readFileSync(dest).length === 0) {
    throw new Error(`Download failed or produced an empty file: ${url}`);
  }
  return dest;
}

function extractArchive(archivePath, destDir) {
  mkdirSync(destDir, { recursive: true });
  const ext = path.extname(archivePath).toLowerCase();
  console.log(`[extract] ${archivePath} (${ext}) -> ${destDir}`);
  if (ext === '.zip') {
    execFileSync('unzip', ['-q', '-o', archivePath, '-d', destDir]);
  } else if (ext === '.7z') {
    execFileSync('7z', ['x', `-o${destDir}`, '-y', archivePath]);
  } else if (ext === '.rar') {
    execFileSync('unrar', ['x', '-y', archivePath, destDir + '/']);
  } else {
    throw new Error(`Unrecognized archive extension: ${ext}. Expected .zip, .7z, or .rar.`);
  }
}

/**
 * Find the directory that directly contains challenge.xml, searching the
 * extraction root itself and then one level of subdirectories (observed
 * so far: NEERC 2014's .7z wraps everything in a top-level "tests/" dir
 * that other years' archives don't have).
 */
function findChallengeXmlDir(root) {
  if (existsSync(path.join(root, 'challenge.xml'))) return root;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(path.join(root, entry.name, 'challenge.xml'))) {
      return path.join(root, entry.name);
    }
  }
  return null;
}

/**
 * Find the directory whose immediate subdirectories are themselves problem
 * folders (each containing a problem.xml) - the fallback used when there's
 * no challenge.xml at all (confirmed real: NEERC 2012's .7z has no
 * challenge.xml anywhere, nesting every problem folder one level under a
 * single "neerc-2012-tests/" wrapper instead).
 */
function findProblemsRootByXml(root, depth = 0) {
  const entries = readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory());
  const problemDirCount = entries.filter(e => existsSync(path.join(root, e.name, 'problem.xml'))).length;
  if (problemDirCount > 0) return root;
  if (depth >= 2) return null;
  for (const entry of entries) {
    const found = findProblemsRootByXml(path.join(root, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Every problem.xml observed so far carries a human-readable comment
 * header naming the letter and title (e.g. "<!-- Problem K. Kingdom
 * Reunion -->"), independent of challenge.xml. Used as the discovery
 * fallback when challenge.xml is entirely missing - confirmed present in
 * every year's problem.xml checked, including years that do have
 * challenge.xml, so it's a reliable cross-year signal, not a one-off.
 */
function discoverProblemsFromHeaders(problemsRoot) {
  const refs = [];
  for (const entry of readdirSync(problemsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const xmlPath = path.join(problemsRoot, entry.name, 'problem.xml');
    if (!existsSync(xmlPath)) continue;
    const xml = readFileSync(xmlPath, 'utf-8');
    const m = xml.match(/<!--\s*Problem\s+([A-Z]\d?)\.\s*([^\n-]+?)\s*-->/);
    if (!m) continue;
    refs.push({ alias: m[1], problemId: entry.name, name: m[2].trim() });
  }
  refs.sort((a, b) => a.alias.localeCompare(b.alias));
  return refs;
}

/**
 * Last-resort fallback for archives with neither challenge.xml nor a
 * parseable problem.xml comment header (confirmed real: NEERC 2013's .rar
 * has neither). Every year checked so far names each problem folder
 * starting with its own contest letter by convention (archery->A,
 * addictive->A, alter->A, ascii->A, ...), and alphabetically sorting the
 * folder names reproduces the correct A, B, C... order every time - so
 * assign letters by alphabetical position rather than trying to extract
 * a title from anywhere, since none exists in this case. The title shown
 * is cosmetic display text only (never used for grading), so a folder-
 * name-derived placeholder is an acceptable, clearly-labeled gap here -
 * what matters for correctness (which folder's tests get served) is
 * unaffected either way.
 */
function discoverProblemsByFolderOrder(problemsRoot) {
  const folders = readdirSync(problemsRoot, { withFileTypes: true })
    .filter(e => e.isDirectory() && existsSync(path.join(problemsRoot, e.name, 'problem.xml')))
    .map(e => e.name)
    .sort();
  return folders.map((folderName, i) => ({
    alias: String.fromCharCode(65 + i),
    problemId: folderName,
    name: folderName.charAt(0).toUpperCase() + folderName.slice(1),
  }));
}

function xmlAttr(tag, name) {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`));
  return m ? m[1] : null;
}

function parseChallengeXml(xml) {
  const refs = [];
  const re = /<problem-ref\b([\s\S]*?)\/>/g;
  let m;
  while ((m = re.exec(xml))) {
    const tag = m[1];
    refs.push({
      alias: xmlAttr(tag, 'alias'),
      problemId: xmlAttr(tag, 'problem-id'),
      name: xmlAttr(tag, 'name'),
    });
  }
  return refs;
}

function parseTimeLimitSeconds(str) {
  // e.g. "3s" -> 3. NEERC 2015's archive omits the "s" suffix entirely
  // (plain "2") on at least one problem - confirmed real, not assumed -
  // so accept the unit as optional rather than required.
  const m = str.match(/^(\d+(?:\.\d+)?)s?$/);
  if (!m) throw new Error(`Unrecognized time-limit format: ${str}`);
  return parseFloat(m[1]);
}

function parseProblemXml(xml) {
  const isInteractive = /<interactor\b/.test(xml);

  const testsetMatch = xml.match(/<testset\b([\s\S]*?)\/>/);
  if (!testsetMatch) throw new Error('No <testset> element found in problem.xml');
  const testsetTag = testsetMatch[1];

  const testCount = parseInt(xmlAttr(testsetTag, 'test-count'), 10);
  const inputHref = xmlAttr(testsetTag, 'input-href'); // e.g. "tests/###"
  const timeLimitSeconds = parseTimeLimitSeconds(xmlAttr(testsetTag, 'time-limit'));
  const memoryLimitBytes = parseInt(xmlAttr(testsetTag, 'memory-limit'), 10);

  const testDir = path.dirname(inputHref); // "tests"
  const testNamePattern = path.basename(inputHref); // "###" or "##"

  // A <verifier> declares a checker is needed, but the binary itself can be
  // compiled for different platforms - executable-id tells you which. Only
  // "java.*" ids are a jar runnable via `java -jar`; others seen in the wild
  // (e.g. "x86.exe.win32") are native Windows binaries this Linux server
  // can't run. Caught for real: Connections and The Final Level both
  // declare a verifier but ship only Check.exe (confirmed via `file` -
  // actual PE32+ Windows executables, not JARs, despite being named
  // "Check.jar" if blindly copied) with no Java-runnable variant in the
  // archive at all - trusting `file` alone silently produced a checker
  // that rejects every submission, including correct ones.
  let checkerFile = null;
  let checkerExecutableId = null;
  const verifierMatch = xml.match(/<verifier\b[^>]*type\s*=\s*"%testlib"[^>]*>([\s\S]*?)<\/verifier>/);
  if (verifierMatch) {
    const binaryMatch = verifierMatch[1].match(/<binary\b([\s\S]*?)\/>/);
    if (binaryMatch) {
      checkerExecutableId = xmlAttr(binaryMatch[1], 'executable-id');
      checkerFile = xmlAttr(binaryMatch[1], 'file');
    }
  }
  const hasUnsupportedChecker = Boolean(checkerFile) && !/^java/.test(checkerExecutableId || '');

  return {
    isInteractive, testCount, testDir, testNamePattern, timeLimitSeconds, memoryLimitBytes,
    checkerFile: hasUnsupportedChecker ? null : checkerFile,
    hasUnsupportedChecker,
    checkerExecutableId,
  };
}

function ingestProblem({ extractedRoot, problemId, alias, name, gymContestId, contestName, idPrefix, archiveUrl, force }) {
  const problemDir = path.join(extractedRoot, problemId);
  if (!existsSync(problemDir)) {
    console.warn(`[skip] ${alias} (${problemId}): folder not found in archive.`);
    return null;
  }

  const problemXmlPath = path.join(problemDir, 'problem.xml');
  if (!existsSync(problemXmlPath)) {
    console.warn(`[skip] ${alias} (${problemId}): no problem.xml.`);
    return null;
  }

  const xml = readFileSync(problemXmlPath, 'utf-8');
  const parsed = parseProblemXml(xml);

  if (parsed.isInteractive) {
    console.warn(`[skip] ${alias} (${problemId}): interactive problem, not supported.`);
    return null;
  }

  if (parsed.hasUnsupportedChecker) {
    // Falling back to exact-match grading here would be actively wrong,
    // not just incomplete: the problem HAS a special judge because exact
    // match is insufficient for it (multiple valid answers), so silently
    // using exact match would reject valid alternate correct submissions
    // while looking like it works for the one official sample answer.
    console.warn(`[skip] ${alias} (${problemId}): checker is a native binary (executable-id="${parsed.checkerExecutableId}"), not yet supported on this server.`);
    return null;
  }

  // Resolve the declared checker (if any) BEFORE touching gymData/, so a
  // problem that can't be graded correctly never gets partially ingested.
  // A declared-but-unresolvable checker gets the same "skip, don't fall
  // back to exact match" treatment as an unsupported native binary, for
  // the same reason - confirmed real for NEERC 2013, which only ships
  // Check.java (checker *source*, never compiled to a jar) for every
  // single problem. Compiling testlib Java sources at ingestion time
  // would recover this, but that's new capability this script doesn't
  // have yet, not something to paper over with a silently-wrong fallback.
  let checkerSrc = null;
  if (parsed.checkerFile) {
    const actualFile = readdirSync(problemDir).find(
      f => f.toLowerCase() === parsed.checkerFile.toLowerCase()
    );
    checkerSrc = actualFile ? path.join(problemDir, actualFile) : null;
    if (!checkerSrc) {
      console.warn(`[skip] ${alias} (${problemId}): declared checker "${parsed.checkerFile}" was not found as a runnable jar in the archive.`);
      return null;
    }
  }

  const gymId = `${idPrefix}-${alias.toLowerCase()}-${problemId}`;
  const targetDir = path.join(GYM_DATA_ROOT, gymId);

  if (existsSync(targetDir) && !force) {
    console.warn(`[skip] ${alias} (${problemId}): ${gymId} already exists (use --force to overwrite).`);
    return null;
  }

  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(path.join(targetDir, 'tests'), { recursive: true });

  const srcTestDir = path.join(problemDir, parsed.testDir);
  const srcFiles = readdirSync(srcTestDir);
  for (const f of srcFiles) {
    copyFileSync(path.join(srcTestDir, f), path.join(targetDir, 'tests', f));
  }

  const meta = {
    id: gymId,
    title: name,
    letter: alias.toUpperCase(),
    contestName,
    gymUrl: `https://codeforces.com/gym/${gymContestId}/problem/${alias.toUpperCase()}`,
    sourceUrl: archiveUrl,
    timeLimitSeconds: parsed.timeLimitSeconds,
    memoryLimitBytes: parsed.memoryLimitBytes,
    testCount: parsed.testCount,
    testDir: 'tests',
    testNamePattern: parsed.testNamePattern,
  };

  if (checkerSrc) {
    mkdirSync(path.join(targetDir, 'checker'), { recursive: true });
    copyFileSync(checkerSrc, path.join(targetDir, 'checker', 'checker.jar'));
    meta.checkerJar = 'checker/checker.jar';
  }

  writeFileSync(path.join(targetDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(`[ok] ${alias} "${name}" -> gymData/${gymId}/ (${parsed.testCount} tests${meta.checkerJar ? ', with checker' : ', exact-match'})`);
  return meta;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const required = ['archive', 'contest-name', 'gym-contest-id', 'id-prefix'];
  for (const r of required) {
    if (!args[r]) {
      console.error(`Missing required --${r}`);
      process.exit(1);
    }
  }

  const only = args.only ? String(args.only).split(',').map(s => s.trim().toUpperCase()) : null;
  const force = Boolean(args.force);

  const archivePath = downloadArchive(args.archive);
  const extractedRoot = mkdtempSync(path.join(tmpdir(), 'neerc-ingest-'));

  try {
    extractArchive(archivePath, extractedRoot);

    // Archive internal layout varies by year - some years put challenge.xml
    // (and every problem folder) directly at the archive root, others wrap
    // everything in one extra top-level directory (seen for real: NEERC
    // 2014's .7z nests it all under "tests/"). Search for challenge.xml
    // rather than assuming a fixed location, and treat whichever directory
    // actually contains it as the effective root for problem lookups.
    let problemsRoot = findChallengeXmlDir(extractedRoot);
    let refs;
    if (problemsRoot) {
      refs = parseChallengeXml(readFileSync(path.join(problemsRoot, 'challenge.xml'), 'utf-8'));
      console.log(`[discover] Found ${refs.length} problems in challenge.xml`);
    } else {
      // Confirmed real: NEERC 2012's .7z has no challenge.xml anywhere at
      // all. Fall back to each problem.xml's own comment header.
      console.warn('[discover] No challenge.xml found - falling back to problem.xml comment headers.');
      problemsRoot = findProblemsRootByXml(extractedRoot);
      if (!problemsRoot) {
        throw new Error('Could not find any problem.xml in the extracted archive - cannot discover problem list.');
      }
      refs = discoverProblemsFromHeaders(problemsRoot);
      if (refs.length === 0) {
        // Confirmed real: NEERC 2013's .rar has problem.xml files with no
        // comment header at all either.
        console.warn('[discover] No parseable problem.xml headers found - falling back to alphabetical folder order.');
        refs = discoverProblemsByFolderOrder(problemsRoot);
      }
      console.log(`[discover] Found ${refs.length} problems via problem.xml discovery`);
    }

    const ingested = [];
    for (const ref of refs) {
      if (only && !only.includes(ref.alias.toUpperCase())) continue;
      const result = ingestProblem({
        extractedRoot: problemsRoot,
        problemId: ref.problemId,
        alias: ref.alias,
        name: ref.name,
        gymContestId: args['gym-contest-id'],
        contestName: args['contest-name'],
        idPrefix: args['id-prefix'],
        archiveUrl: args.archive,
        force,
      });
      if (result) ingested.push(result);
    }

    console.log(`\nIngested ${ingested.length} / ${only ? only.length : refs.length} requested problem(s).`);
  } finally {
    rmSync(extractedRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
