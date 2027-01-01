import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const script = readFileSync(join(root, 'tooling/intake-test-pg/start-ci.sh'), 'utf8')
const compose = readFileSync(join(root, 'tooling/intake-test-pg/compose.yaml'), 'utf8')
const workflowDirectory = join(root, '.github/workflows')

function assignment(name) {
  const match = script.match(new RegExp(`^${name}=(\\S+)$`, 'm'))
  assert.ok(match, name)
  return match[1]
}

function serverSettings() {
  const block = script.match(/settings='\n([^']*)'/)
  assert.ok(block, 'settings block')
  return block[1]
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

const workflows = readdirSync(workflowDirectory)
  .filter((name) => name.endsWith('.yml'))
  .sort()
  .map((name) => ({
    name,
    text: readFileSync(join(workflowDirectory, name), 'utf8'),
  }))

test('CI starts the disposable server with the compose file settings', () => {
  const settings = serverSettings()
  assert.deepEqual(settings, [
    'max_connections=200',
    'shared_buffers=256MB',
    'fsync=off',
    'synchronous_commit=off',
    'full_page_writes=off',
  ])
  for (const setting of settings) {
    assert.match(compose, new RegExp(`- ${setting}\\n`))
  }
  assert.equal(assignment('IMAGE'), 'postgres:17')
  assert.match(compose, /image: postgres:17\n/)
  assert.equal(assignment('MEMORY'), '3g')
  assert.match(compose, /mem_limit: 3g\n/)
  assert.equal(assignment('PIDS_LIMIT'), '512')
  assert.match(compose, /pids_limit: 512\n/)
  assert.equal(assignment('TMPFS_SIZE'), '2g')
  assert.match(compose, /\/var\/lib\/postgresql\/data:size=2g\n/)
  assert.match(script, /pg_isready -h 127\.0\.0\.1/)
})

test('CI gives the database two CPUs on a four-vCPU runner', () => {
  assert.equal(assignment('CPUS'), '2')
  assert.match(compose, /INTAKE_TEST_PG_CPUS:-3/)
  assert.equal(assignment('SHM_SIZE'), '256m')
})

test('the container name is one docker exec accepts', () => {
  assert.match(assignment('CONTAINER_NAME'), /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/)
  assert.match(script, /INTAKE_TEST_PG_CONTAINER=%s/)
})

test('every workflow database is this container and no service container', () => {
  const password = assignment('PASSWORD')
  const callers = []
  for (const workflow of workflows) {
    assert.doesNotMatch(workflow.text, /image: postgres/)
    assert.doesNotMatch(workflow.text, /job\.services\.postgres/)
    assert.doesNotMatch(workflow.text, /INTAKE_TEST_PG_CONTAINER:/)
    const calls = workflow.text.match(/sh tooling\/intake-test-pg\/start-ci\.sh/g) ?? []
    if (workflow.text.includes('INTAKE_TEST_ADMIN_URL:')) {
      assert.ok(calls.length > 0, workflow.name)
      assert.match(
        workflow.text,
        new RegExp(`postgresql://postgres:${password}@127\\.0\\.0\\.1:5432/postgres`),
      )
    }
    callers.push(...calls.map(() => workflow.name))
  }
  assert.deepEqual(callers, ['deep.yml', 'deep.yml', 'intake-tests.yml', 'test.yml'])
})
