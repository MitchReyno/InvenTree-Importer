import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ESLint } from 'eslint'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

test('TypeScript parses when both ESLint configs are loaded', async () => {
  await import(pathToFileURL(join(root, 'eslint.config.mjs')).href)
  await import(pathToFileURL(join(root, 'frontend/eslint.config.js')).href)

  const cases = [
    {
      cwd: root,
      config: join(root, 'eslint.config.mjs'),
      file: 'intake-server/src/inventory/datasheet.test.ts',
    },
    {
      cwd: root,
      config: join(root, 'eslint.config.mjs'),
      file: 'contracts/tests/unit/local/testing-builders.test.ts',
    },
    {
      cwd: join(root, 'frontend'),
      config: join(root, 'frontend/eslint.config.js'),
      file: 'vite.config.ts',
    },
    {
      cwd: join(root, 'frontend'),
      config: join(root, 'frontend/eslint.config.js'),
      file: 'eslint.config.js',
    },
    {
      cwd: join(root, 'frontend'),
      config: join(root, 'frontend/eslint.config.js'),
      file: 'scripts/generate-tokens.cjs',
    },
  ]

  for (const { cwd, config, file } of cases) {
    const eslint = new ESLint({ cwd, overrideConfigFile: config })
    const [result] = await eslint.lintFiles([file])
    const fatal = result.messages.filter((message) => message.fatal)
    assert.deepEqual(
      fatal.map((message) => message.message),
      [],
      file,
    )
  }
})
