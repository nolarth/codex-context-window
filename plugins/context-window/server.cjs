'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { getConversationUsage } = require('./usage.cjs');
const { version } = require('./.codex-plugin/plugin.json');

const resourceUri = 'ui://context-window/panel.html';
const mimeType = 'text/html;profile=mcp-app';
const serverInfo = { name: 'context-window', title: 'Context Window', version };
const panel = fs.readFileSync(path.join(__dirname, 'panel.html'), 'utf8');
const capabilities = { tools: {}, resources: {} };
const inputSchema = { type: 'object', properties: {}, additionalProperties: false };
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const tools = [
  {
    name: 'open_context_window',
    title: 'Context Window',
    description: 'Open the live cumulative usage table for the current local Codex chat.',
    inputSchema,
    annotations,
    _meta: {
      ui: { resourceUri },
      'openai/ui': { entrypoints: [{ type: 'thread' }], preferredModelDisplayMode: 'fullscreen' },
    },
  },
  {
    name: 'refresh_context_window',
    title: 'Refresh Context Window',
    description: 'Read updated cumulative totals for the open Context Window panel.',
    inputSchema,
    annotations,
    _meta: { ui: { visibility: ['app'] } },
  },
];

const resource = { uri: resourceUri, name: 'Context Window', mimeType };

function threadFromHost(meta) {
  // The Codex host scopes these calls to the conversation owning the content tab.
  return meta?.threadId ?? meta?.thread_id ?? meta?.['x-codex-turn-metadata']?.threadId;
}

async function handle(method, params = {}) {
  switch (method) {
    case 'initialize':
      return { protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(params.protocolVersion)
        ? params.protocolVersion : '2025-11-25', capabilities, serverInfo };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools };
    case 'resources/list':
      return { resources: [resource] };
    case 'resources/templates/list':
      return { resourceTemplates: [] };
    case 'resources/read':
      if (params.uri !== resourceUri) throw { code: -32602, message: 'Unknown Context Window resource' };
      return { contents: [{ ...resource, text: panel, _meta: {
        'openai/ui': { availableDisplayModes: ['fullscreen'], preferredDisplayMode: 'fullscreen' },
      } }] };
    case 'tools/call': {
      if (!tools.some((tool) => tool.name === params.name)) throw { code: -32602, message: 'Unknown Context Window tool' };
      const summary = await getConversationUsage(threadFromHost(params._meta));
      return { content: [], structuredContent: summary };
    }
    default:
      throw { code: -32601, message: 'Method not found' };
  }
}

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', async (line) => {
  let request;
  try { request = JSON.parse(line); } catch {
    send({ id: null, error: { code: -32700, message: 'Invalid JSON' } });
    return;
  }
  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    send({ id: request?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } });
    return;
  }
  if (!Object.hasOwn(request, 'id')) return;

  try {
    send({ id: request.id, result: await handle(request.method, request.params) });
  } catch (error) {
    send({ id: request.id, error: { code: error.code ?? -32603, message: error.message ?? 'Internal server error' } });
  }
});
