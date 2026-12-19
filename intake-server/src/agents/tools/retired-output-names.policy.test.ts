import { assert, test, describe } from 'vitest'
import { readdir, readFile } from 'node:fs/promises'

describe('retired-output-names', () => {
  // Refusal tests still name them, to prove the schemas refuse them.
  const RETIRED = [/examine-identity\/1/, /\bagreement['"]?\s*:/, /['"]agreement['"]/]
  const ROOTS = ['../../', '../../../../contracts/src/', '../../../../frontend/src/']

  async function sourceFiles(root: string) {
    const directory = new URL(root, import.meta.url)
    const files = await readdir(directory, { recursive: true })
    return files
      .filter((file) => /\.(ts|tsx|cjs|mjs)$/.test(file) && !/\.test\.tsx?$/.test(file))
      .map((file) => new URL(file, directory))
  }

  test('no source names examine-identity/1 or an agreement field', async () => {
    const found: string[] = []
    for (const root of ROOTS) {
      const files = await sourceFiles(root)
      assert.isAbove(files.length, 20, root)
      for (const file of files) {
        const text = await readFile(file, 'utf8')
        for (const pattern of RETIRED) {
          if (pattern.test(text)) {
            found.push(`${file.pathname.split('/').slice(-3).join('/')}: ${pattern}`)
          }
        }
      }
    }
    assert.deepEqual(found, [])
  })

  test('the patterns catch the retired names', () => {
    const named = (text: string) => RETIRED.some((pattern) => pattern.test(text))
    assert.ok(named("schema_version: 'examine-identity/1'"))
    assert.ok(named("{ agreement: 'read' }"))
    assert.ok(named("required: ['agreement']"))
    assert.isFalse(named('function disagreement(conflict) {}'))
    assert.isFalse(named("schema_version: 'examine-identity/2'"))
  })
})
