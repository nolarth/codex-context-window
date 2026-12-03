'use strict';

const fs = require('node:fs');
const files = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { usdPerMillionTokens } = require('./prices.json');

const integer = new Intl.NumberFormat('en-US');
const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const modelSlug = /^[a-z0-9][a-z0-9.-]{0,79}$/i;
const relevantEvent = /"type"\s*:\s*"(?:task_started|task_complete|turn_aborted|token_count)"/;

function tokenUsage(raw) {
  if (!raw) return null;
  const {
    input_tokens: input,
    cached_input_tokens: cached = 0,
    cache_write_input_tokens: write = 0,
    output_tokens: output,
    reasoning_output_tokens: reasoning = 0,
    total_tokens: total,
  } = raw;

  if (![input, cached, write, output, reasoning, total].every(Number.isSafeInteger)) return null;
  if (cached < 0 || write < 0 || input < cached + write || output < 0 || reasoning < 0) return null;
  const billedOutput = total === input + output + reasoning ? output + reasoning : output;
  if (total !== input + billedOutput || reasoning > billedOutput) return null;
  return { input, cached, write, output: billedOutput, total };
}

function difference(current, previous) {
  if (!current || !previous) return null;
  const input = current.input - previous.input;
  const cached = current.cached - previous.cached;
  const write = current.write - previous.write;
  const output = current.output - previous.output;
  if (cached < 0 || write < 0 || input < cached + write || output < 0) return null;
  return { input, cached, write, output, total: input + output };
}

async function readTurn(transcript, turnId) {
  const input = fs.createReadStream(transcript, { encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let active;
  let latest;
  let previous;

  try {
    for await (const line of lines) {
      const type = /"type"\s*:\s*"([a-z_]+)"/.exec(line.slice(0, 160))?.[1];
      if (type === 'event_msg' ? !relevantEvent.test(line) : !['turn_context', 'token_usage_record'].includes(type)) continue;

      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const data = entry.payload;
      if (!data || entry.type !== type) continue;

      if (type === 'event_msg' && data.type === 'task_started') {
        active = {
          id: data.turn_id,
          started: Date.parse(entry.timestamp) || data.started_at * 1000,
          contextLimit: data.model_context_window,
          records: new Map(),
          samples: [],
        };
      } else if (type === 'event_msg' && data.type === 'token_count') {
        const info = data.info;
        const cumulative = tokenUsage(info?.total_token_usage);
        const last = tokenUsage(info?.last_token_usage);
        const usage = difference(cumulative, previous) ?? last;
        if (cumulative) previous = cumulative;
        if (!active || (data.turn_id && data.turn_id !== active.id) || !usage?.total) continue;
        active.samples.push(usage);
        active.lastInput = last?.input ?? usage.input;
        active.contextLimit = info?.model_context_window ?? active.contextLimit;
      } else if (active && data.turn_id === active.id) {
        if (type === 'turn_context') active.model = data.model;
        if (type === 'token_usage_record' && typeof data.response_id === 'string') {
          const usage = tokenUsage(data.usage);
          if (usage?.total) active.records.set(data.response_id, usage);
        }
        if (type === 'event_msg' && data.type === 'task_complete') {
          active.duration = data.duration_ms ?? Date.parse(entry.timestamp) - active.started;
          latest = active;
          if (turnId === active.id) return active;
          active = undefined;
        }
        if (type === 'event_msg' && data.type === 'turn_aborted') active = undefined;
      }
    }
    if (!turnId) return latest;
    return active?.id === turnId ? active : undefined;
  } finally {
    lines.close();
    input.destroy();
  }
}

function durationText(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return 'elapsed time unavailable';
  if (milliseconds < 1000) return `${integer.format(milliseconds)} ms`;
  const seconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const parts = [];
  if (hours) parts.push(`${integer.format(hours)}h`);
  if (minutes) parts.push(`${minutes}m`);
  parts.push(`${seconds % 60}s`);
  return parts.join(' ');
}

function estimate(model, requests) {
  if (!model) return null;
  const baseModel = model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  if (!Object.hasOwn(usdPerMillionTokens, baseModel)) return null;
  const rates = usdPerMillionTokens[baseModel];
  let usd = 0;
  for (const { input, cached, write, output } of requests) {
    const long = input > rates.longAfter;
    usd += (
      ((input - cached - write) * rates.input + cached * rates.cached + write * rates.input * 1.25)
      * (long ? 2 : 1) + output * rates.output * (long ? 1.5 : 1)
    ) / 1_000_000;
  }
  return usd;
}

function summarize(turn, observedAt, hookModel) {
  if (!turn) return 'Context Window · No local usage record for this task.';
  const duration = durationText(turn.duration ?? observedAt - turn.started);
  const records = [...turn.records.values()];
  const total = (requests) => requests.reduce((sum, request) => sum + request.total, 0);
  // The live token events also cover older logs without per-response records.
  const requests = total(records) >= total(turn.samples) ? records : turn.samples;
  if (!requests.length) return `Context Window · ${duration} · Token usage and API cost estimate unavailable.`;

  const sum = (key) => requests.reduce((result, request) => result + request[key], 0);
  const model = [turn.model, hookModel].find((value) => typeof value === 'string' && modelSlug.test(value));
  const usd = estimate(model, requests);
  const cost = usd === null ? 'API cost estimate unavailable' : `≈ $${money.format(usd)} USD (Standard API)`;
  const result = [
    'Context Window',
    duration,
    `${integer.format(sum('total'))} tokens (${integer.format(sum('input'))} input, ${integer.format(sum('cached'))} cached, ${integer.format(sum('output'))} output)`,
    cost,
  ];
  if (model) result.push(model);
  const lastInput = turn.lastInput ?? requests.at(-1).input;
  if (Number.isSafeInteger(turn.contextLimit) && turn.contextLimit > 0) {
    result.push(`Last input ${integer.format(lastInput)} / ${integer.format(turn.contextLimit)} (${percent.format(lastInput / turn.contextLimit)})`);
  }
  return result.join(' · ');
}

async function findTranscript(threadId) {
  if (typeof threadId !== 'string' || !uuid.test(threadId)) return undefined;
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const dateDirs = async (dir, pattern) => (await files.readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
    .map((entry) => path.join(dir, entry.name)).sort().reverse();

  for (const year of await dateDirs(path.join(codexHome, 'sessions'), /^\d{4}$/)) {
    for (const month of await dateDirs(year, /^\d{2}$/)) {
      for (const day of await dateDirs(month, /^\d{2}$/)) {
        const file = (await files.readdir(day)).find((name) => name.endsWith(`-${threadId}.jsonl`));
        if (file) return path.join(day, file);
      }
    }
  }
  return undefined;
}

async function run() {
  const observedAt = Date.now();
  const manual = process.argv[2] === '--latest';
  const report = (text) => process.stdout.write(`${manual ? text : JSON.stringify(text ? { systemMessage: text } : {})}\n`);

  try {
    let turn;
    let model;
    if (manual) {
      const transcript = await findTranscript(process.env.CODEX_THREAD_ID);
      if (transcript) turn = await readTurn(transcript);
    } else {
      const event = JSON.parse(fs.readFileSync(0, 'utf8'));
      if (event.hook_event_name !== 'Stop' || !event.turn_id) return report('');
      const transcript = event.transcript_path || await findTranscript(event.session_id);
      if (transcript) turn = await readTurn(transcript, event.turn_id);
      model = event.model;
    }
    report(summarize(turn, observedAt, model));
  } catch {
    report('Context Window · Could not read the local task record.');
  }
}

run();
