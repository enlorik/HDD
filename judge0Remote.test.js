import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { createRemoteProgram, runRemoteSamples } from './judge0Remote.js';

const env = { JUDGE0_URL:'https://judge0-ce.p.rapidapi.com', JUDGE0_API_KEY:'fake', JUDGE0_RAPIDAPI_HOST:'judge0-ce.p.rapidapi.com' };
const limits = { cpu_time_limit: 2, memory_limit: 128_000 };
const text = s => Buffer.from(s).toString('base64');
const publicFixture = { sourceUrl:'https://neerc.ifmo.ru/archive/2017/neerc-2017-tests.zip' };
const archiveDigest = '21e3a3472916f1747ca2b0bd694f40aad7e5c71e1f526e40aec2aadffc6e0359';

function fakeJudge() {
  return vi.fn()
    .mockResolvedValueOnce(Response.json([{ token:'a' }, { token:'b' }]))
    .mockResolvedValueOnce(Response.json({ submissions: [
      { token:'b', status:{ id:3 }, stdout:text('42\n') },
      { token:'a', status:{ id:3 }, stdout:text('7\n') },
    ] }));
}

describe('remote public judge', () => {
  for (const [language, id] of [['python', 71], ['cpp', 54]]) {
    it('sends ' + language + ' only to the judge and maps results in original order', async () => {
      const fetchImpl = fakeJudge();
      const samples = [{ input:'α', output:'7' }, { input:'β', output:'42' }];
      const actual = await runRemoteSamples(language, 'my source', samples, limits, {
        env, fetchImpl, pollWait:()=>Promise.resolve(),
      });
      const [url, options] = fetchImpl.mock.calls[0];
      expect(url).toBe('https://judge0-ce.p.rapidapi.com/submissions/batch?base64_encoded=true');
      expect(options.redirect).toBe('error');
      expect(options.headers['X-RapidAPI-Key']).toBe('fake');
      const sent = JSON.parse(options.body).submissions;
      expect(sent.map(x=>x.stdin)).toEqual([text('α'), text('β')]);
      expect(sent[0]).toMatchObject({
        source_code:text('my source'), language_id:id, enable_network:false,
        cpu_time_limit:2, wall_time_limit:7, memory_limit:128_000,
        number_of_runs:1,
      });
      for (const s of sent) expect(s).not.toHaveProperty('expected_output');
      expect(actual.map(x=>[x.sample,x.matches])).toEqual([[1,true],[2,true]]);
    });
  }

  it('fails closed without credentials and on a mismatched URL', async () => {
    const fetchImpl = vi.fn();
    await expect(createRemoteProgram('cpp', '', { fetchImpl, env:{} })).rejects.toThrow('not configured');
    await expect(createRemoteProgram('cpp', '', { fetchImpl, env:{ ...env,JUDGE0_URL:'https://other.invalid' } }))
      .rejects.toThrow('does not match');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not forward Gym inputs without an eligible archive or separate dedicated judge', async () => {
    const fetchImpl = vi.fn();
    const publicEnv = { ...env, HDD_GYM_JUDGE_MODE:'public-neerc-v1' };
    await expect(createRemoteProgram('cpp', '', { fetchImpl, env, gymManifest:publicFixture, archiveDigest }))
      .rejects.toThrow('not configured');
    await expect(createRemoteProgram('cpp', '', {
      fetchImpl,env:publicEnv,gymManifest:publicFixture,archiveDigest:'unrecognized',
    })).rejects.toThrow('not configured');
    await expect(createRemoteProgram('cpp', '', {
      fetchImpl,env:publicEnv,gymManifest:{ sourceUrl:'https://private.example/cases.zip' },archiveDigest,
    })).rejects.toThrow('not configured');
    await expect(createRemoteProgram('cpp','', {
      fetchImpl,gymManifest:publicFixture,env:{ ...env,HDD_GYM_JUDGE_MODE:'dedicated',
        JUDGE0_GYM_URL:env.JUDGE0_URL,JUDGE0_GYM_API_KEY:'not-the-same-key' },
    })).rejects.toThrow('separate private judge origin');
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(createRemoteProgram('cpp','', {
      fetchImpl,env:publicEnv,gymManifest:publicFixture,archiveDigest,
    })).resolves.toBeTypeOf('function');
  });

  it('does not include the upstream response or credentials in failures', async () => {
    const apiBody = 'provider message with sensitive data';
    const fetchImpl = vi.fn().mockResolvedValue(new Response(apiBody,{ status:429 }));
    const judge = await createRemoteProgram('cpp','source',{ env,fetchImpl });
    await expect(judge(['input'], limits)).rejects.toThrow(/^Isolated judge HTTP 429\.$/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
