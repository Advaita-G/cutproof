import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { MODEL_ID, ModelBudget, ModelCallError, childEnv, createClaudeCliProvider, runClaude } from '../src/model.mjs';

const temp = () => mkdtempSync(path.join(tmpdir(), 'cutproof-model-'));
const validators = { scout: (value) => (value.ok === true ? [] : ['ok must be true']) };
const request = { agent: { id: 'scout' }, messages: [{ role: 'system', content: 'You are a test agent.' }, { role: 'user', content: '{"queue":[]}' }], metadata: { caseId: 'a', unit: 'u' } };
const reply = (value) => ({ code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: typeof value === 'string' ? value : JSON.stringify(value) }), stderr: '', timedOut: false });
const failure = (stderr, timedOut = false) => ({ code: 1, stdout: '', stderr, timedOut });

function setup({ max = 10, replies, cacheDir = null }) {
  const dir = temp();
  const budget = new ModelBudget(path.join(dir, 'budget.json'), max);
  const queue = [...replies];
  const events = [];
  const executed = [];
  const provider = createClaudeCliProvider({
    budget, validators, cacheDir, timeoutMs: 1000, onCall: (e) => events.push(e),
    execute: async (call) => { executed.push(call); return queue.shift(); },
  });
  return { dir, budget, provider, events, executed };
}

describe('claude-cli provider', () => {
  it('is an Omega model provider named claude-cli', () => {
    const { provider } = setup({ replies: [] });
    assert.equal(provider.id, MODEL_ID);
    assert.equal(MODEL_ID, 'claude-cli');
    assert.deepEqual(provider.supports, ['text']);
  });

  it('returns a valid JSON reply and sends the instructions and input on stdin', async () => {
    const { provider, executed, budget } = setup({ replies: [reply({ ok: true })] });
    const out = await provider.generate(request);
    assert.deepEqual(JSON.parse(out.content), { ok: true });
    assert.match(executed[0].prompt, /You are a test agent\.[\s\S]*## Input\n\{"queue":\[\]\}/);
    assert.equal(budget.used, 1);
  });

  it('passes only the content of a tool result to the agent', async () => {
    const { provider, executed } = setup({ replies: [reply({ ok: true })] });
    const wrapped = JSON.stringify({ id: 'tool_call_9', name: 'scout_prep', ok: true, content: { queue: ['a'] } });
    await provider.generate({ ...request, messages: [{ role: 'user', content: wrapped }] });
    assert.match(executed[0].prompt, /## Input\n\{"queue":\["a"\]\}/);
    assert.doesNotMatch(executed[0].prompt, /tool_call_9/);
  });

  it('rejects prose, arrays and replies the agent validator refuses', async () => {
    for (const bad of ['sure! here you go', '[1,2]', '{"ok":false}']) {
      const { provider } = setup({ replies: [reply(bad)] });
      await assert.rejects(provider.generate(request), (error) => error instanceof ModelCallError && error.kind === 'invalid_output');
    }
  });

  it('retries one transient failure, once', async () => {
    const recovered = setup({ replies: [failure('API overloaded, try later'), reply({ ok: true })] });
    assert.deepEqual(JSON.parse((await recovered.provider.generate(request)).content), { ok: true });
    assert.equal(recovered.executed.length, 2);
    assert.equal(recovered.budget.used, 2, 'the retry also counts against the budget');

    const stuck = setup({ replies: [failure('', true), failure('', true), reply({ ok: true })] });
    await assert.rejects(stuck.provider.generate(request), (error) => error.kind === 'transient');
    assert.equal(stuck.executed.length, 2);
  });

  it('does not retry a plain failure', async () => {
    const { provider, executed } = setup({ replies: [failure('unknown option'), reply({ ok: true })] });
    await assert.rejects(provider.generate(request), (error) => error.kind === 'failed');
    assert.equal(executed.length, 1);
  });

  it('holds instead of calling when the budget is spent, and the count survives a restart', async () => {
    const { provider, budget, executed, events, dir } = setup({ max: 1, replies: [reply({ ok: true }), reply({ ok: true })] });
    await provider.generate(request);
    const held = await provider.generate({ ...request, messages: [{ role: 'user', content: '{"queue":["other"]}' }] });
    assert.deepEqual(JSON.parse(held.content), { hold: 'budget_spent' });
    assert.equal(executed.length, 1, 'no process was started after the budget was spent');
    assert.equal(events.at(-1).outcome, 'hold');

    const afterRestart = new ModelBudget(path.join(dir, 'budget.json'), 1);
    assert.equal(afterRestart.used, 1);
    assert.equal(afterRestart.reserve().ok, false);
    assert.throws(() => new ModelBudget(path.join(dir, 'x.json'), -1), RangeError);
  });

  it('holds on the plan limit and stays held without more calls', async () => {
    const { provider, executed, budget } = setup({ replies: [failure('Claude usage limit reached'), reply({ ok: true })] });
    assert.deepEqual(JSON.parse((await provider.generate(request)).content), { hold: 'plan_limit' });
    assert.deepEqual(JSON.parse((await provider.generate(request)).content), { hold: 'plan_limit' });
    assert.equal(executed.length, 1);
    assert.equal(budget.hold.reason, 'plan_limit');
  });

  it('reuses a saved answer instead of spending a call again', async () => {
    const cacheDir = temp();
    const first = setup({ replies: [reply({ ok: true })], cacheDir });
    await first.provider.generate(request);
    const second = setup({ replies: [], cacheDir });
    const out = await second.provider.generate(request);
    assert.deepEqual(JSON.parse(out.content), { ok: true });
    assert.equal(second.executed.length, 0);
    assert.equal(second.budget.used, 0);
    assert.equal(second.events[0].outcome, 'cache_hit');
  });
});

describe('claude process', () => {
  it('removes API credentials from the environment', () => {
    const env = childEnv({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', PATH: '/bin' });
    assert.deepEqual(env, { PATH: '/bin' });
  });

  it('runs in print mode with JSON output, no tools, no settings, prompt on stdin', async () => {
    const dir = temp();
    const fake = path.join(dir, 'claude');
    writeFileSync(fake, `#!${process.execPath}
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({ args: process.argv.slice(2), input, key: process.env.ANTHROPIC_API_KEY ?? null, token: process.env.ANTHROPIC_AUTH_TOKEN ?? null }));
});
`);
    chmodSync(fake, 0o755);
    const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };
    process.env.ANTHROPIC_API_KEY = 'must-not-leak';
    process.env.ANTHROPIC_AUTH_TOKEN = 'must-not-leak';
    try {
      const out = await runClaude({ command: fake, prompt: 'hello', timeoutMs: 10_000 });
      const seen = JSON.parse(out.stdout);
      assert.equal(seen.input, 'hello');
      assert.equal(seen.key, null);
      assert.equal(seen.token, null);
      assert.ok(seen.args.includes('-p'));
      assert.deepEqual(seen.args.slice(seen.args.indexOf('--output-format'), seen.args.indexOf('--output-format') + 2), ['--output-format', 'json']);
      assert.deepEqual(seen.args.slice(seen.args.indexOf('--tools'), seen.args.indexOf('--tools') + 2), ['--tools', '']);
      assert.deepEqual(seen.args.slice(seen.args.indexOf('--setting-sources'), seen.args.indexOf('--setting-sources') + 2), ['--setting-sources', '']);
    } finally {
      for (const [name, value] of [['ANTHROPIC_API_KEY', saved.key], ['ANTHROPIC_AUTH_TOKEN', saved.token]]) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('kills a process that exceeds the time limit', async () => {
    const dir = temp();
    const fake = path.join(dir, 'claude');
    writeFileSync(fake, `#!${process.execPath}\nsetTimeout(() => {}, 60000);\n`);
    chmodSync(fake, 0o755);
    const out = await runClaude({ command: fake, prompt: 'x', timeoutMs: 200 });
    assert.equal(out.timedOut, true);
  });
});
