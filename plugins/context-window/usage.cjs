'use strict';

const fs = require('node:fs');
const files = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { usdPerMillionTokens } = require('./prices.json');

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const relevantEvent = /"type"\s*:\s*"(?:task_started|task_complete|turn_aborted|token_count)"/;
const emptyUsage = { input: 0, cached: 0, write: 0, output: 0, total: 0 };

function tokenUsage(raw) {
  if (!raw) return null;
  const { input_tokens: input, cached_input_tokens: cached = 0, cache_write_input_tokens: write = 0,
    output_tokens: output, reasoning_output_tokens: reasoning = 0, total_tokens: total } = raw;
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

function estimate(model, requests) {
  const baseModel = model?.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  if (!baseModel || !Object.hasOwn(usdPerMillionTokens, baseModel)) return null;
  const rates = usdPerMillionTokens[baseModel];
  let usd = 0;
  for (const { input, cached, write, output } of requests) {
    const long = input > rates.longAfter;
    const inputCost = (input - cached - write) * rates.input + cached * rates.cached + write * rates.input * 1.25;
    usd += (inputCost * (long ? 2 : 1) + output * rates.output * (long ? 1.5 : 1)) / 1_000_000;
  }
  return usd;
}

function createIndex() {
  return {
    offset: 0, decoder: new StringDecoder('utf8'), carry: '', active: null, previous: null,
    completed: new Set(), usage: { ...emptyUsage }, elapsedMs: 0, estimatedUsd: 0, pricedTasks: 0,
    unpricedTasks: 0, missingUsageTasks: 0, missingDurationTasks: 0, lastContext: null,
  };
}

function recordCompletion(index, turn, data, timestamp) {
  if (index.completed.has(turn.id)) return;
  index.completed.add(turn.id);
  const duration = data.duration_ms ?? Date.parse(timestamp) - turn.started;
  if (Number.isFinite(duration) && duration >= 0) index.elapsedMs += duration;
  else index.missingDurationTasks++;

  const records = [...turn.records.values()];
  const total = (requests) => requests.reduce((sum, request) => sum + request.total, 0);
  // Legacy logs can carry usage only in the live token counter.
  const requests = total(records) >= total(turn.samples) ? records : turn.samples;
  if (!requests.length) {
    index.missingUsageTasks++;
    return;
  }
  for (const request of requests) {
    for (const key of Object.keys(emptyUsage)) index.usage[key] += request[key];
  }
  const usd = estimate(turn.model, requests);
  if (usd === null) index.unpricedTasks++;
  else {
    index.estimatedUsd += usd;
    index.pricedTasks++;
  }
  if (Number.isSafeInteger(turn.contextLimit) && turn.contextLimit > 0) {
    index.lastContext = { input: turn.lastInput ?? requests.at(-1).input, limit: turn.contextLimit };
  }
}

function ingest(index, line) {
  const type = /"type"\s*:\s*"([a-z_]+)"/.exec(line.slice(0, 160))?.[1];
  if (type === 'event_msg' ? !relevantEvent.test(line) : !['turn_context', 'token_usage_record'].includes(type)) return;

  let entry;
  try { entry = JSON.parse(line); } catch { return; }
  const data = entry.payload;
  if (!data || entry.type !== type) return;
  const turn = index.active;

  if (type === 'event_msg' && data.type === 'task_started' && typeof data.turn_id === 'string') {
    if (turn?.id === data.turn_id || index.completed.has(data.turn_id)) return;
    index.active = { id: data.turn_id, records: new Map(), samples: [],
      started: Date.parse(entry.timestamp) || data.started_at * 1000, contextLimit: data.model_context_window };
  } else if (type === 'event_msg' && data.type === 'token_count') {
    const info = data.info;
    const cumulative = tokenUsage(info?.total_token_usage);
    const last = tokenUsage(info?.last_token_usage);
    const usage = difference(cumulative, index.previous) ?? last;
    if (cumulative) index.previous = cumulative;
    if (turn && (!data.turn_id || data.turn_id === turn.id) && usage?.total) {
      turn.samples.push(usage);
      turn.lastInput = last?.input ?? usage.input;
      turn.contextLimit = info?.model_context_window ?? turn.contextLimit;
    }
  } else if (turn && data.turn_id === turn.id) {
    if (type === 'turn_context' && typeof data.model === 'string') turn.model = data.model;
    if (type === 'token_usage_record' && typeof data.response_id === 'string') {
      const usage = tokenUsage(data.usage);
      if (usage?.total) turn.records.set(data.response_id, usage);
    }
    if (type === 'event_msg' && data.type === 'task_complete') {
      recordCompletion(index, turn, data, entry.timestamp);
      index.active = null;
    }
    if (type === 'event_msg' && data.type === 'turn_aborted') index.active = null;
  }
}

async function listEntries(dir, options) {
  try { return await files.readdir(dir, options); } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function findTranscript(threadId) {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const dateDirs = async (dir, pattern) => (await listEntries(dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
    .map((entry) => path.join(dir, entry.name)).sort().reverse();
  const suffix = `-${threadId}.jsonl`;
  for (const year of await dateDirs(path.join(codexHome, 'sessions'), /^\d{4}$/)) {
    for (const month of await dateDirs(year, /^\d{2}$/)) {
      for (const day of await dateDirs(month, /^\d{2}$/)) {
        const file = (await listEntries(day)).find((name) => name.endsWith(suffix));
        if (file) return path.join(day, file);
      }
    }
  }
  return null;
}

async function readAppend(index, transcript, size) {
  if (size === index.offset) return;
  const stream = fs.createReadStream(transcript, { start: index.offset, end: size - 1 });
  try {
    for await (const chunk of stream) {
      const lines = (index.carry + index.decoder.write(chunk)).split('\n');
      index.carry = lines.pop();
      for (const line of lines) ingest(index, line);
      index.offset += chunk.length;
    }
  } finally {
    stream.destroy();
  }
}

const transcripts = new Map();

async function getConversationUsage(threadId) {
  if (typeof threadId !== 'string' || !uuid.test(threadId)) return { state: 'no-chat' };
  let cache = transcripts.get(threadId);
  if (!cache) {
    cache = { index: createIndex(), queue: Promise.resolve() };
    if (transcripts.size >= 16) transcripts.delete(transcripts.keys().next().value);
    transcripts.set(threadId, cache);
  }

  async function refresh() {
    try {
      if (!cache.path) cache.path = await findTranscript(threadId);
      if (!cache.path) return { state: 'no-transcript' };
      const stat = await files.stat(cache.path);
      const identity = `${stat.ino}:${stat.birthtimeMs}`;
      if (stat.size < cache.index.offset || cache.identity !== identity) cache.index = createIndex();
      cache.identity = identity;
      const index = cache.index;
      await readAppend(index, cache.path, stat.size);
      return { state: 'ready', running: Boolean(index.active), completedTasks: index.completed.size,
        elapsedMs: index.elapsedMs, usage: { ...index.usage }, estimatedUsd: index.estimatedUsd,
        pricedTasks: index.pricedTasks, unpricedTasks: index.unpricedTasks,
        missingUsageTasks: index.missingUsageTasks, missingDurationTasks: index.missingDurationTasks,
        lastContext: index.lastContext };
    } catch (error) {
      if (error.code === 'ENOENT') {
        cache.path = null;
        return { state: 'no-transcript' };
      }
      return { state: 'unavailable' };
    }
  }

  cache.queue = cache.queue.then(refresh, refresh);
  return cache.queue;
}

module.exports = { getConversationUsage };
