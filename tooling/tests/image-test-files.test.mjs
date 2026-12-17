import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'

// An image that copies a package's `src` leaves out the tests that sit beside that source.

const root = resolve(import.meta.dirname, '../..')
const DOCKERFILES = [
  'tooling/deployment/images/app.Dockerfile',
  'intake-server/media-image/Dockerfile',
]

function holdsTests(directory) {
  return readdirSync(join(root, directory), { recursive: true }).some((file) =>
    String(file).endsWith('.test.ts'),
  )
}

/** The `<package>/src` directories a Dockerfile copies from its build context. */
function copiedSources(dockerfile) {
  const sources = readFileSync(join(root, dockerfile), 'utf8')
    .split('\n')
    .map((line) => line.match(/^COPY (?!--from)(\S+\/src) /)?.[1])
    .filter(Boolean)
  return [...new Set(sources)]
}

for (const dockerfile of DOCKERFILES) {
  test(`${dockerfile} leaves out the tests beside the source it copies`, () => {
    const withTests = copiedSources(dockerfile).filter(holdsTests)
    assert.notDeepEqual(withTests, [], 'the Dockerfile copies no source that holds tests')
    const ignoreFile = `${dockerfile}.dockerignore`
    assert.ok(existsSync(join(root, ignoreFile)), `${ignoreFile} is missing`)
    const lines = readFileSync(join(root, ignoreFile), 'utf8').split('\n')
    for (const source of withTests) {
      const excluded = lines.lastIndexOf(`${source}/**/*.test.ts`)
      assert.notEqual(excluded, -1, `${ignoreFile} does not exclude ${source}/**/*.test.ts`)
      // A later pattern wins, so the exclusion comes after the line that lets the source in.
      assert.ok(excluded > lines.lastIndexOf(`!${source}/**`), `${source}: let back in afterwards`)
    }
  })
}

test('the decoder build stages its ignore file beside the Dockerfile', () => {
  const script = readFileSync(join(root, 'intake-server/scripts/build-media-image.cjs'), 'utf8')
  assert.match(script, /media-image\/Dockerfile\.dockerignore/)
  assert.match(script, /join\(context, 'Dockerfile\.dockerignore'\)/)
})
