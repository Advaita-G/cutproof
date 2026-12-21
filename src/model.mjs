import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digest, readJson, writeJsonAtomic } from './journal.mjs';

export const MODEL_ID = 'claude-cli';

const STRIPPED_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
const PLAN_LIMIT = /usage limit|rate limit|limit reached|out of (?:extra )?usage|quota|credit balance|plan limit|overage/i;
const TRANSIENT = /overloaded|temporar|timed? ?out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network|\b5\d\d\b/i;
const MAX_OUTPUT_BYTES = 2_000_000;
const ATTEMPTS = 2; // the first try plus one retry for a transient failure

export class ModelCallError extends Error {
  /** kind: transient | plan_limit | invalid_output | failed */
  constructor(kind, message) {
    super(message);
    this.name = 'ModelCallError';
    this.kind = kind;
  }
}

/** The environment the claude process gets: no API credentials, so it can only use the signed-in plan. */
export function childEnv(env = process.env) {
  const clean = { ...env };
  for (const name of STRIPPED_ENV) delete clean[name];
  return clean;
}

/**
 * Hard cap on model calls for a whole run. The count is saved before each
 * call starts, so a restart or a killed call can never hide a spent call.
 */
export class ModelBudget {
  constructor(file, max) {
    if (!Number.isInteger(max) || max < 0) throw new RangeError('maxModelCalls must be a non-negative integer');
    this.file = file;
    this.max = max;
  }

  #read() {
    return readJson(this.file, { used: 0, hold: null });
  }

  get used() {
    return this.#read().used;
  }

  get hold() {
    return this.#read().hold;
  }

  /** Take one call. Returns {ok:true} or {ok:false, reason}. */
  reserve() {
    const state = this.#read();
    if (state.hold) return { ok: false, reason: state.hold.reason };
    if (state.used >= this.max) return { ok: false, reason: 'budget_spent' };
    writeJsonAtomic(this.file, { ...state, used: state.used + 1 });
    return { ok: true, used: state.used + 1 };
  }

  /** Stop all further calls, for example after the plan limit. */
  setHold(reason) {
    writeJsonAtomic(this.file, { ...this.#read(), hold: { reason, at: new Date().toISOString() } });
  }
}

/**
 * The image files a request may show the model. Each must be a real absolute path without
 * characters that mean something in a permission rule, so a rule names exactly one file.
 */
function imagePaths(images = []) {
  const isUsable = (file) => {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !/\.(?:jpe?g|png)$/i.test(file) || /[()[\]{}*?!,\\\r\n]/.test(file)) return false;
    try {
      return realpathSync(file) === file && statSync(file).isFile();
    } catch {
      return false;
    }
  };
  if (!Array.isArray(images) || !images.every(isUsable)) throw new ModelCallError('failed', `not usable image files: ${JSON.stringify(images)}`);
  return images;
}

/**
 * Run `claude` in print mode with JSON output; the prompt goes in on stdin. Without images
 * it has no tools. With images it has only Read, allowed for exactly those files, and it
 * starts in an empty folder because Read needs no permission inside the working folder.
 */
export async function runClaude({ images = [], ...options }) {
  if (images.length === 0) return spawnClaude({ ...options, tools: ['--tools', ''] });
  const cwd = mkdtempSync(path.join(tmpdir(), 'cutproof-view-'));
  const rules = images.map((file) => `Read(/${file})`); // a rule for an absolute path starts with "//"
  try {
    return await spawnClaude({ ...options, cwd, tools: ['--tools', 'Read', '--allowedTools', ...rules, '--strict-mcp-config'] });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function spawnClaude({ prompt, timeoutMs, model = null, command = 'claude', signal, tools, cwd }) {
  const args = ['-p', '--output-format', 'json', ...tools, '--setting-sources', '', '--no-session-persistence'];
  if (model) args.push('--model', model);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, env: childEnv() });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    signal?.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
    const keep = (text, chunk) => (text.length < MAX_OUTPUT_BYTES ? text + chunk : text);
    child.stdout.on('data', (chunk) => {
      stdout = keep(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = keep(stderr, chunk);
    });
    child.stdin.on('error', () => {}); // a process that exits early closes the pipe
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new ModelCallError(error.code === 'EAGAIN' ? 'transient' : 'failed', `${command} could not start: ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(prompt);
  });
}

const textOf = (message) => (typeof message.content === 'string'
  ? message.content
  : message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n'));

/** Omega hands an agent step the previous tool result; the agent should see only that tool's content. */
function unwrapBrief(text) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && typeof value.name === 'string' && 'ok' in value && 'content' in value) {
      return typeof value.content === 'string' ? value.content : JSON.stringify(value.content);
    }
  } catch {
    // plain text input
  }
  return text;
}

function parseJson(text) {
  const bare = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/, '$1');
  let value;
  try {
    value = JSON.parse(bare);
  } catch {
    throw new ModelCallError('invalid_output', 'reply is not a single JSON value');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ModelCallError('invalid_output', 'reply must be one JSON object');
  }
  return value;
}

/** Turn the CLI result into the model's text, or throw a classified error. */
function readReply({ code, stdout, stderr, timedOut }, timeoutMs) {
  if (timedOut) throw new ModelCallError('transient', `claude timed out after ${timeoutMs} ms`);
  let envelope = null;
  try {
    envelope = JSON.parse(stdout);
    if (Array.isArray(envelope)) envelope = envelope.find((item) => item?.type === 'result') ?? null;
  } catch {
    envelope = null;
  }
  const detail = `${typeof envelope?.result === 'string' ? envelope.result : ''} ${stderr}`.trim();
  if (code !== 0 || envelope?.is_error) {
    const kind = PLAN_LIMIT.test(detail) ? 'plan_limit' : TRANSIENT.test(detail) ? 'transient' : 'failed';
    throw new ModelCallError(kind, `claude exited with ${code}: ${detail.slice(0, 300) || 'no output'}`);
  }
  if (typeof envelope?.result !== 'string') throw new ModelCallError('failed', 'claude returned no result text');
  return envelope.result;
}

/**
 * The Omega ModelProvider for the real model. Each agent has an output
 * validator; a reply that is not one valid JSON object is an error.
 * When the budget is spent or the plan limit is hit, generate() returns
 * {"hold": reason} instead of calling the model.
 */
export function createClaudeCliProvider({
  budget, validators, execute = runClaude, timeoutMs = 180_000, model = null, cacheDir = null, onCall = () => {},
}) {
  const respond = (content) => ({ content });
  const holdReply = (reason) => respond(JSON.stringify({ hold: reason }));

  return {
    id: MODEL_ID,
    supports: ['text'],

    async generate(request) {
      const agentId = request.agent.id;
      const validate = validators[agentId];
      if (!validate) throw new Error(`no output validator for agent ${agentId}`);

      const system = request.messages.filter((m) => m.role === 'system' || m.role === 'developer').map(textOf).join('\n\n');
      const lastUser = [...request.messages].reverse().find((m) => m.role === 'user');
      const brief = unwrapBrief(lastUser ? textOf(lastUser) : '');
      let briefValue = null;
      try {
        briefValue = JSON.parse(brief);
      } catch {
        briefValue = null;
      }
      const images = imagePaths(briefValue?.images);
      const look = images.length > 0 ? `\n\n## Images\nOpen each of these files with Read before you answer:\n${images.join('\n')}` : '';
      const prompt = `${system}${look}\n\n## Input\n${brief}\n\nAnswer with exactly one JSON object and nothing else: no prose, no code fence.`;
      const base = { agentId, caseId: request.metadata?.caseId ?? null, unit: request.metadata?.unit ?? null, inputDigest: digest(briefValue ?? brief) };

      // A finished answer whose checkpoint was lost to a crash is reused, not paid for twice.
      const cacheFile = cacheDir ? path.join(cacheDir, `${digest([agentId, request.metadata?.unit ?? null, prompt])}.json`) : null;
      const cached = cacheFile ? readJson(cacheFile) : null;
      if (cached) {
        onCall({ ...base, outcome: 'cache_hit', attempt: 0, elapsedMs: 0 });
        return respond(cached.content);
      }

      for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        const slot = budget.reserve();
        if (!slot.ok) {
          onCall({ ...base, outcome: 'hold', reason: slot.reason, attempt, elapsedMs: 0 });
          return holdReply(slot.reason);
        }
        const started = Date.now();
        try {
          const reply = await execute({ prompt, images, timeoutMs, model, signal: request.signal });
          const value = parseJson(readReply(reply, timeoutMs));
          const problems = validate(value, briefValue);
          if (problems.length > 0) throw new ModelCallError('invalid_output', problems.join('; '));
          const content = JSON.stringify(value);
          if (cacheFile) writeJsonAtomic(cacheFile, { content });
          onCall({ ...base, outcome: 'ok', attempt, elapsedMs: Date.now() - started, callsUsed: slot.used, outputDigest: digest(value) });
          return respond(content);
        } catch (error) {
          const kind = error.kind ?? 'failed';
          onCall({ ...base, outcome: kind, reason: error.message, attempt, elapsedMs: Date.now() - started, callsUsed: slot.used });
          if (kind === 'plan_limit') {
            budget.setHold('plan_limit');
            return holdReply('plan_limit');
          }
          if (kind !== 'transient' || attempt === ATTEMPTS) throw error;
        }
      }
      throw new ModelCallError('failed', 'unreachable');
    },
  };
}
