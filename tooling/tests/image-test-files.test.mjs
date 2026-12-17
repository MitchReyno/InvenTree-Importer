import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'

// An image that copies a package's `src` leaves out the tests that sit beside that source.

const root = resolve(import.meta.dirname, '../..')

/** Every tracked Dockerfile, so a new image is held to the rule without being listed here. */
const DOCKERFILES = execFileSync('git', ['ls-files', '--', '*Dockerfile'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean)

function holdsTests(directory) {
  return readdirSync(join(root, directory), { recursive: true }).some((file) =>
    String(file).endsWith('.test.ts'),
  )
}

/** The `<package>/src` directories a Dockerfile copies from its build context. */
function copiedSources(dockerfile) {
  const sources = readFileSync(join(root, dockerfile), 'utf8')
    .split('\n')
    .filter((line) => /^COPY\s/.test(line) && !/\s--from=/.test(line))
    .flatMap((line) => line.split(/\s+/).slice(1, -1))
    .filter((source) => /^[\w-]+\/src\/?$/.test(source))
    .map((source) => source.replace(/\/$/, ''))
  return [...new Set(sources)].filter(
    (source) => existsSync(join(root, source)) && holdsTests(source),
  )
}

const withSources = DOCKERFILES.filter((dockerfile) => copiedSources(dockerfile).length > 0)

// Pinned, so a copy this file stops recognising fails here instead of going unchecked.
test('the app and the decoder images copy these source trees with tests beside them', () => {
  assert.deepEqual(
    Object.fromEntries(withSources.sort().map((file) => [file, copiedSources(file).sort()])),
    {
      'intake-server/media-image/Dockerfile': ['contracts/src', 'media-decoder/src'],
      'tooling/deployment/images/app.Dockerfile': [
        'contracts/src',
        'intake-server/src',
        'media-decoder/src',
        'test-kit/src',
      ],
    },
  )
})

for (const dockerfile of withSources) {
  test(`${dockerfile} leaves out the tests beside the source it copies`, () => {
    const ignoreFile = `${dockerfile}.dockerignore`
    assert.ok(existsSync(join(root, ignoreFile)), `${ignoreFile} is missing`)
    const lines = readFileSync(join(root, ignoreFile), 'utf8').split('\n')
    for (const source of copiedSources(dockerfile)) {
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
