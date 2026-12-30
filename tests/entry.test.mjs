import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { home, root, safeId } from '../core/env.mjs'
const shell = join(root, 'scripts/editor.sh')
test('OpenFilm MCP 能以本项目环境握手和列举工具', (t) => {
  const input =
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'editor-test', version: '1' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n') + '\n'
  const out = execFileSync('bash', [shell, 'mcp'], {
    input,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
  })
  const replies = out
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x))
  const list = replies.find((r) => r.id === 2).result.tools
  t.diagnostic('tools=' + list.length)
  assert.equal(replies.find((r) => r.id === 1).result.serverInfo.version, '0.6.1')
  assert.ok(['film_render', 'film_look', 'film_history'].every((n) => list.some((o) => o.name === n)))
})
test('项目编号与独立数据根目录', () => {
  assert.throws(() => safeId('../other'))
  assert.throws(() => safeId('/Volumes'))
  assert.notEqual(root, home)
  assert.equal(safeId('剪辑-01'), '剪辑-01')
})
