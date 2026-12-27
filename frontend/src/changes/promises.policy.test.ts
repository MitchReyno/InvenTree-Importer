import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const SRC = join(__dirname, '..')

/** How a sentence reads when it says what preparing, or the next round, does or needs first. */
const PROMISE =
  /[Pp]repar(?:e|es|ing) (?:the lots? |its lots |it )?again|[Nn]ext round|(?:sent|added|created|made|set) again|never (?:sent|added|created|made) again|before (?:preparing|approving)|send it again/

/** The sentences like that which promise nothing of a round, and so need no key. */
const OTHERWISE: Record<string, string> = {
  'components/review/ManualWorkspace.tsx': 'words for a refusal, which name what was refused',
  'components/review/ApprovalCheck.tsx': 'the heading of the server’s own issues',
  'components/settings/agents/PageSaveBar.tsx': 'a settings save',
  'components/settings/agents/UnsureValuesForm.tsx': 'what an agent is told',
  'records/outcome-words.ts': 'a value an agent proposed',
}

const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** What this round does, which is known. */
const THIS_ROUND = /This round (?:never|doesn’t|won’t) [^.]* again/g

const promises = (source: string) =>
  withoutComments(source)
    .replace(THIS_ROUND, '')
    .split('\n')
    .filter((line) => PROMISE.test(line))

test('every sentence about preparing again is written in promises.ts, whose keys the server tests', () => {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
    (file) => /\.tsx?$/.test(file) && !/\.test\.|\/fixtures\/|^test\//.test(file),
  )
  const found = files.filter((file) => promises(readFileSync(join(SRC, file), 'utf8')).length)
  expect(found.sort()).toEqual(['changes/promises.ts', ...Object.keys(OTHERWISE)].sort())
})

test('the search finds a promise in text or JSX, and not in a comment', () => {
  const planted = [
    "const a = 'Fix it, then prepare again.'",
    '<p>The next round adds it.</p>',
    'const b = `It isn’t sent again.`',
    '// The next round adds it.',
    '/** Never sent again. */',
    'const nextRound = 1',
    "' This round doesn’t send it again.'",
  ].join('\n')
  expect(promises(planted)).toHaveLength(3)
})
