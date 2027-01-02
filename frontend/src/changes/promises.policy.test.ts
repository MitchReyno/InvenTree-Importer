import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const SRC = join(__dirname, '..')

/** How a sentence reads when it says what preparing, a round, an approval or the runner does or needs. */
const PROMISE = new RegExp(
  [
    /[Pp]repar(?:e|es|ing) (?:\S+ ){0,3}again/,
    /[Nn]ext round/,
    /(?:sent|added|created|made|set|adds?|sends?) (?:it |this |them )?again/,
    /before (?:preparing|approving)/,
    /[Aa]pproval (?:never |doesn’t |only )?(?:add|appl|change|fill|make|send|set)/,
    /only after (?:you )?approv/,
    /Try again sends each/,
    /keeps checking/,
    /(?:is|are|isn’t|aren’t|starts) (?:sent )?(?:by \S*sel(?:f|ves)|once the r)/,
    /gets? no file/,
  ]
    .map(({ source }) => source)
    .join('|'),
)

const REFUSAL = 'the answer to a refusal, which names what was refused'
const THIS_ROUND = 'what this round does, which is known'
const WAITS = 'nothing is created without an approval'
const NOT_A_ROUND = 'not about a round'

/** The sentences like that which need no key, each with why. */
const OTHERWISE: Record<string, string> = {
  'This round doesn’t send it again.': THIS_ROUND,
  'This round never sends it again.': THIS_ROUND,
  'If it is any other record, prepare the lots again to see which draft to change.': REFUSAL,
  'To approve an older one, prepare its lots again.': REFUSAL,
  'Settle these in Review, then prepare again.': 'the heading of the server’s own issues',
  'Changing the lots prepares them again.': 'what the page itself does',
  'One approval makes the changes confirmed here to the Part InvenTree already has.':
    'what the list is for',
  'One approval applies it': 'the state of a value nothing stops, by the server’s own word',
  'created only after approval': WAITS,
  'New supplier … · created only after approval': WAITS,
  'New location … · created only after approval': WAITS,
  'Nothing is created from this form; it is created only after you approve it in Review, on a target that supports new records.':
    WAITS,
  'You confirm it before approving the lot.': 'what an agent is told',
  'Confirm or replace it before approving the lot.': 'a value an agent proposed',
  'Check it and send again.': NOT_A_ROUND,
  'This may not have been saved, and it can’t be sent again from here.': NOT_A_ROUND,
  'Check your answers and send again.': NOT_A_ROUND,
  'Reload shows what is saved; nothing is sent again.': NOT_A_ROUND,
}

/** A file's text without comments, on one line, with each value put in it as `…`. */
const flat = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{' '\}/g, ' ')
    .replace(/\$?\{[^{}'"`]*\}/g, '…')
    .replace(/\s+/g, ' ')

/** Whether it reads as words, not as code between two texts. */
const prose = (sentence: string) => sentence.includes(' ') && !/=|\w\(|\w\[|: …/.test(sentence)

const promises = (source: string) =>
  (flat(source).match(/[^.!?'"`<>{}]+[.!?]?/g) ?? [])
    .map((sentence) => sentence.trim())
    .filter((sentence) => prose(sentence) && PROMISE.test(sentence))

test('every promise about another round or an approval is in promises.ts, whose keys the server tests', () => {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !/\.test\.|\/fixtures\/|^test\//.test(file) &&
      file !== 'changes/promises.ts',
  )
  const found = files.flatMap((file) => promises(readFileSync(join(SRC, file), 'utf8')))
  expect([...new Set(found)].sort()).toEqual(Object.keys(OTHERWISE).sort())
})

test('the search finds a promise in text or JSX, over lines, and not in a comment', () => {
  const found = [
    "const a = 'Fix it, then prepare again.'",
    '<p>The next round adds it.</p>',
    'const b = `It isn’t sent again.`',
    '<p>\n  Correct it, then prepare\n  the lots again.\n</p>',
    'const c = `${has}, and approval never adds another.`',
    'const d = `${why} The runner keeps checking.`',
    '<p>A stopped file isn’t sent by itself.</p>',
    'const e = `Try again sends each file.`',
    '<p>\n  Clear it before{" "}\n  approving.\n</p>'.replaceAll('"', "'"),
  ]
  for (const planted of found) {
    expect(promises(planted), planted).toHaveLength(1)
  }
  const others = ['// The next round adds it.', '/** Never sent again. */', 'const nextRound = 1']
  expect(promises(others.join('\n'))).toEqual([])
})
