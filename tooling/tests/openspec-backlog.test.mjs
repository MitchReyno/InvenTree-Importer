import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import '../openspec/backlog.test.cjs'
import { inventory, select } from '../openspec/backlog.cjs'

test('the CLI filters priority and returns exact current owners', () => {
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['tooling/openspec/backlog.cjs', '--json', ...args], {
        encoding: 'utf8',
      }),
    )
  assert.deepEqual(
    cli('BI-012').map((r) => r.id),
    ['BI-012', 'BI-074'],
  )
  const rows = cli('--priority', 'High')
  assert.ok(rows.every((row) => row.priority === 'High' && !row.historical))
  const history = inventory('.')
  for (const id of ['BI-010', 'BI-026', 'BI-027']) {
    const row = select(history, id)[0]
    assert.ok(row.priorChange)
    assert.deepEqual(
      select(history, row.priorChange).map((r) => r.name),
      [row.priorChange, row.name],
    )
  }
})
test('offline briefs coexist with archived work, stale sidecars are refused', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'brief-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ['idea', 'archive/2026-12-20-old']) {
    const dir = join(root, 'openspec/changes', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.openspec.yaml'), 'schema: bench-intake\n')
    writeFileSync(join(dir, 'README.md'), '# Brief\n')
  }
  const rows = inventory(root)
  assert.deepEqual(
    select(rows).map((r) => r.name),
    ['idea'],
  )
  assert.equal(select(rows, 'old')[0].title, 'Brief')
  assert.equal(select(rows, null, { history: true }).length, 2)
  writeFileSync(join(root, 'openspec/changes/idea/planning.json'), '{}')
  assert.throws(() => inventory(root), /Obsolete/)
})
