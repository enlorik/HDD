import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publicGymProblem, runGymProblem } from './gymRunner.js';

const gymId = 'example';
const temporary = [];

async function fixture(testCount, checkerJar = undefined) {
  const root = await mkdtemp(path.join(tmpdir(), 'hdd-gym-test-'));
  temporary.push(root);
  const files = path.join(root, gymId, 'tests');
  await mkdir(files, { recursive:true });
  await writeFile(path.join(root,gymId,'meta.json'), JSON.stringify({
    id:gymId,title:'example title', testCount, testDir:'tests',testNamePattern:'##',
    timeLimitSeconds:2,memoryLimitBytes:134217728,checkerJar,
  }));
  for (let i=1;i<=testCount;i++) {
    const basename = String(i).padStart(2,'0');
    await writeFile(path.join(files,basename),'hidden input '+i);
    await writeFile(path.join(files,basename+'.a'),'hidden answer '+i);
  }
  return root;
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(dir=>rm(dir,{recursive:true,force:true})));
});

describe('Gym full-suite judging', () => {
  it('judges all 22 cases, not just samples, with no case data in the public verdict', async () => {
    const dataRoot = await fixture(22);
    const run = vi.fn(async cases=>cases.map(value => ({
      status:{ id:3 }, stdout:value.replace('input','answer'), stderr:'private diagnostics',
    })));
    const runProgram = vi.fn(async ()=>run);
    const result = await runGymProblem('source',gymId,'python',{ dataRoot,runProgram });
    expect(result).toEqual({ gymId,total:22,passedCount:22,status:'done',failedTest:null });
    expect(run.mock.calls.map(([inputs])=>inputs.length)).toEqual([1,8,8,5]);
    expect(run.mock.calls.flatMap(([inputs])=>inputs)).toHaveLength(22);
  });

  it('uses the trusted checker and does not expose a failed case or echoed inputs', async () => {
    const dataRoot = await fixture(5,'checker/trusted.jar');
    const runProgram = async()=>async cases=>cases.map(stdout=>({ status:{ id:3 },stdout,
      stderr:'secret input echoed',compile_output:'private diagnostics' }));
    const runChecker = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const result = await runGymProblem('source',gymId,'cpp',{ dataRoot,runProgram,runChecker });
    expect(runChecker).toHaveBeenCalledTimes(2);
    expect(runChecker.mock.calls[1][3]).toBe('hidden input 2');
    expect(result).toEqual({
      gymId,total:5,passedCount:1,status:'done',failedTest:{ index:2,status:'mismatch' },
    });
  });

  it('stops after the first compile error and emits no provider diagnostics', async () => {
    const dataRoot = await fixture(5);
    const run = vi.fn().mockResolvedValue([{ status:{id:6},compile_output:'not public' }]);
    const result = await runGymProblem('source',gymId,'cpp',{ dataRoot,runProgram:async()=>run });
    expect(run).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('compilation_error');
    expect(result).not.toHaveProperty('compileOutput');
  });

  it('only serves Gym listing metadata', () => {
    const result = publicGymProblem({ id:gymId, letter:'A', contestName:'NEERC', testCount:22,
      sourceUrl:'private.zip', checkerJar:'private.jar', tests:[{ input:'private input' }],
    });
    expect(result).toMatchObject({ id:gymId,letter:'A',testCount:22,contestName:'NEERC' });
    expect(result).not.toHaveProperty('sourceUrl');
    expect(result).not.toHaveProperty('checkerJar');
    expect(result).not.toHaveProperty('tests');
  });
});
