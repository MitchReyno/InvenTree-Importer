import { test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { containerOomKills } from '#/agents/container-memory.ts'

describe('container-memory', () => {
  test("the container's out-of-memory kill count is read from its cgroup events", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'bench-memory-events-'))
    testCleanup(t).after(() => rm(dir, { recursive: true, force: true }))
    const events = join(dir, 'memory.events')
    await writeFile(events, 'low 0\nhigh 0\nmax 12\noom 2\noom_kill 3\noom_group_kill 0\n')
    assert.equal(containerOomKills(events), 3)
    await writeFile(events, 'low 0\noom 2\n')
    assert.equal(containerOomKills(events), undefined)
    await writeFile(events, 'oom_kill many\n')
    assert.equal(containerOomKills(events), undefined)
    assert.equal(containerOomKills(join(dir, 'missing')), undefined)
  })
})
