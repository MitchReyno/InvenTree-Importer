import { assert, describe, test } from 'vitest'
import { generator } from '#test/support/continuation.ts'
import {
  BASE64_MIN_BYTES,
  BEARER_REACH,
  bearerSpans,
  decodedFully,
  decodedWithStarts,
  environmentSecrets,
  ESCAPE_LAYERS,
  jwtSpans,
  LEAK_WINDOW,
  partialEnding,
  quotingUndone,
  Redactor,
  startOf,
  tooDeeplyEscaped,
  unescapeJson,
} from './raw-output-redaction.ts'

const VALUE = 'correct-horse-battery'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'

const known = (...values: string[]) =>
  new Redactor(values.map((value, index) => ({ value, label: `SECRET_${index}` })))

/** `text` quoted as a JSON string `layers` times, without the outer quotes. */
function quoted(text: string, layers: number) {
  let result = text
  for (let layer = 0; layer < layers; layer += 1) {
    result = JSON.stringify(result).slice(1, -1)
  }
  return result
}

const spansOf = (text: string, spans: [number, number][]) =>
  spans.map(([start, end]) => text.slice(start, end))

describe('raw-output-redaction', () => {
  describe('environmentSecrets', () => {
    test('long values under credential names are taken, labelled with their name', () => {
      assert.deepEqual(
        environmentSecrets({
          API_KEY: '12345678',
          my_token_file: 'abcdefgh',
          DB_PASSWORD: '1234567',
          PATH: '/usr/bin:/bin',
          CLIENT_SECRET: undefined,
        }),
        [
          { value: '12345678', label: 'API_KEY' },
          { value: 'abcdefgh', label: 'my_token_file' },
        ],
      )
    })
  })

  describe('escapes', () => {
    test('each kept character maps to where it starts in the raw text', () => {
      const mapped = decodedWithStarts('a\\u0062c\\/d')!

      assert.strictEqual(mapped.text, 'abc/d')
      assert.deepEqual(
        [0, 1, 2, 3, 4, 5].map((at) => startOf(mapped, at)),
        [0, 1, 7, 8, 10, 11],
      )
    })

    test('text without escapes is its own kept form', () => {
      const mapped = decodedWithStarts('plain')!

      assert.strictEqual(mapped.text, 'plain')
      assert.isUndefined(mapped.starts)
      assert.strictEqual(startOf(mapped, 3), 3)
      assert.strictEqual(startOf(mapped, 99), 5)
    })

    test('one call undoes one layer, and the full form undoes them all', () => {
      const twice = '\\u005cu0061'

      assert.strictEqual(unescapeJson(twice), '\\u0061')
      assert.strictEqual(decodedFully(twice), 'a')
    })

    test('escapes past the layer limit are refused whole, naming only their size', () => {
      let text = 'a'
      for (let layer = 0; layer < ESCAPE_LAYERS; layer += 1) {
        text = `\\u${text.charCodeAt(0).toString(16).padStart(4, '0')}${text.slice(1)}`
      }
      assert.strictEqual(decodedFully(text), 'a')
      const deeper = `\\u005c${text.slice(1)}`

      assert.isUndefined(decodedFully(deeper))
      assert.strictEqual(known().redact(deeper), tooDeeplyEscaped(deeper))
      assert.strictEqual(tooDeeplyEscaped('é'), '[raw-output: too deeply escaped, 2 bytes]')
    })

    test('quoting is undone to the original at any depth, and other backslashes stay', () => {
      const text = 'line\n"quoted"\ttab \\ é'
      for (const layers of [0, 1, 2, 4]) {
        assert.strictEqual(
          quotingUndone(quoted(text, layers))!.text,
          // The text's own backslash is followed by a space, so it is never an escape.
          text,
          `${layers} layers`,
        )
      }
      assert.strictEqual(quotingUndone('C:\\dir \\u12 \\')!.text, 'C:\\dir \\u12 \\')
    })
  })

  describe('patterns', () => {
    test('the token after Bearer goes with everything in reach, up to whitespace', () => {
      const token = 't'.repeat(BEARER_REACH + 20)
      const text = `Authorization: Bearer ${token} after`

      assert.deepEqual(spansOf(text, bearerSpans(text)), [`Bearer ${token}`])
    })

    test('padding longer than the reach cannot hide a token', () => {
      const text = `bearer${' '.repeat(BEARER_REACH + 30)}abc.def after`
      const [span] = spansOf(text, bearerSpans(text))

      assert.isTrue(span!.endsWith('abc.def'))
    })

    test('a quoted escape between Bearer and its token is formatting', () => {
      const text = quoted(`Bearer\n${'k'.repeat(BEARER_REACH + 5)} tail`, 2)
      const result = known().redact(text)

      assert.notInclude(result, 'kkk')
      assert.include(result, 'tail')
    })

    test('a web token needs its header, payload and second dot; the signature may be empty', () => {
      const unsigned = JWT.slice(0, JWT.lastIndexOf('.') + 1)

      assert.deepEqual(spansOf(`x ${JWT} y`, jwtSpans(`x ${JWT} y`)), [JWT])
      assert.deepEqual(spansOf(`${unsigned} y`, jwtSpans(`${unsigned} y`)), [unsigned])
      assert.deepEqual(spansOf(`id_${JWT}`, jwtSpans(`id_${JWT}`)), [JWT])
      for (const text of [
        'no header here.payload1.sig',
        'eyJhbGciOiJIUzI1NiJ9.short.sig',
        'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0',
        'eyJhbGci.eyJzdWIiOiIxIn0.sig',
        'eyJhbGciOiJIUzI1NiJ9 . eyJzdWIiOiIxIn0.sig',
      ]) {
        assert.deepEqual(jwtSpans(text), [], text)
      }
    })

    test('two web tokens in one text are both found', () => {
      const text = `${JWT} and ${JWT}`

      assert.deepEqual(spansOf(text, jwtSpans(text)), [JWT, JWT])
    })

    test('key shapes are redacted without knowing the value, and short ones are left', () => {
      const redactor = known()

      assert.strictEqual(
        redactor.redact(`a=sk-ant-${'x'.repeat(10)}! b=sk-${'y'.repeat(16)}`),
        'a=[redacted: anthropic key]! b=[redacted: api key]',
      )
      assert.strictEqual(redactor.replacements, 2)
      assert.strictEqual(redactor.redact('sk-ant-short sk-tiny'), 'sk-ant-short sk-tiny')
    })

    test('only a base64 run at the minimum becomes its size, padding included', () => {
      const run = 'A'.repeat(BASE64_MIN_BYTES)

      assert.strictEqual(
        known().redact(`data:${run}==;`),
        `data:[base64: ${BASE64_MIN_BYTES + 2} bytes];`,
      )
      assert.strictEqual(known().redact(run.slice(1)), run.slice(1))
    })
  })

  describe('Redactor', () => {
    test('a known value goes in plain, escaped and quoted forms, with the rest kept', () => {
      const value = 'pa"ss\\word\n1'
      const redactor = known(value)
      for (const text of [value, quoted(value, 1), quoted(value, 2)]) {
        assert.strictEqual(redactor.redact(`<${text}>`), '<[redacted: SECRET_0]>', text)
      }
      const unicode = [...VALUE]
        .map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
        .join('')
      assert.strictEqual(known(VALUE).redact(unicode), '[redacted: SECRET_0]')
    })

    test('overlapping matches become one replacement, named for the known value', () => {
      const redactor = known('abcdefgh', 'ghijklmn')

      assert.strictEqual(redactor.redact('x abcdefghijklmn y'), 'x [redacted: SECRET_0] y')
      assert.strictEqual(redactor.replacements, 1)
      const key = `sk-${'z'.repeat(20)}`
      assert.strictEqual(known(key.slice(5)).redact(key), '[redacted: SECRET_0]')
    })

    test('the first label of a repeated value stands, and an empty value matches nothing', () => {
      const redactor = new Redactor([
        { value: VALUE, label: 'FIRST' },
        { value: VALUE, label: 'SECOND' },
        { value: '', label: 'EMPTY' },
      ])

      assert.strictEqual(redactor.redact(`a ${VALUE}`), 'a [redacted: FIRST]')
      assert.deepEqual(redactor.knownForms(), [VALUE])
    })

    test('a value learned later is found in text already kept, patterns left alone', () => {
      const redactor = known()
      const text = `Bearer x ${VALUE}`
      assert.isFalse(redactor.leaksKnownValue(text))
      redactor.add([{ value: VALUE, label: 'LATER' }])

      assert.isTrue(redactor.leaksKnownValue(text))
      assert.strictEqual(redactor.redactValues(text), 'Bearer x [redacted: LATER]')
    })

    test('a home directory is shortened only as a whole path prefix', () => {
      const redactor = new Redactor([], ['/Users/sam/', '/Users/sam/work', '/'])

      assert.strictEqual(redactor.redact('/Users/sam/a /Users/sam'), '~/a ~')
      assert.strictEqual(redactor.redact('/Users/sam/work/a'), '~/a')
      assert.strictEqual(redactor.redact('/Users/samantha/a'), '/Users/samantha/a')
    })
  })

  describe('leaks', () => {
    test('any window of a known value is a leak, and one character less is not', () => {
      const redactor = known(VALUE)
      for (let at = 0; at + LEAK_WINDOW <= VALUE.length; at += 1) {
        assert.isTrue(redactor.leaks(`..${VALUE.slice(at, at + LEAK_WINDOW)}..`), String(at))
        assert.isFalse(redactor.leaks(`..${VALUE.slice(at, at + LEAK_WINDOW - 1)}..`), String(at))
      }
    })

    test('a value shorter than the window counts only whole', () => {
      const redactor = known('short')

      assert.isTrue(redactor.leaks('a short b'))
      assert.isFalse(redactor.leaks('a shor b'))
    })

    test("a credential's public prefix alone is not a leak", () => {
      const redactor = known('sk-ant-oat01-Zq8Wm3Rt5Yp')

      assert.isFalse(redactor.leaksKnownValue('uses sk-ant-oat01- tokens'))
      assert.isTrue(redactor.leaksKnownValue('uses ant-oat01-Z'))
    })

    test('any credential pattern left in a line is a leak', () => {
      const redactor = known()
      for (const text of [`sk-ant-${'x'.repeat(10)}`, 'a BEARER b', JWT]) {
        assert.isTrue(redactor.patternRemains(text), text)
        assert.isTrue(redactor.leaks(text), text)
      }
      assert.isFalse(redactor.leaks('[redacted: authorization] ok'))
    })

    test('nothing redacted still leaks, over seeded mixes of secrets, quoting and filler', () => {
      const values = [VALUE, 'pa"ss\\word\n12345', 'short']
      const pieces = [...values, JWT, 'Bearer abcdefghijkl', `sk-ant-${'q'.repeat(12)}`]
      const filler = [' ', 'ok ', '\n', '"', '{"a":1}', 'é ', '\\ ']
      for (let seed = 1; seed <= 200; seed += 1) {
        const random = generator(seed)
        let text = ''
        for (let part = 0; part < 6; part += 1) {
          text += random.chance(0.5) ? random.pick(pieces) : random.pick(filler)
        }
        const raw = quoted(text, random.pick([0, 1, 2])!)
        const redactor = known(...values)
        const kept = redactor.redact(raw)

        assert.isFalse(redactor.leaks(kept), `seed ${seed}: ${JSON.stringify(raw)} → ${kept}`)
      }
    })
  })

  describe('cut text', () => {
    test('the longest ending that begins a value is measured, as a direct search finds it', () => {
      const direct = (form: string, text: string) => {
        for (let size = Math.min(form.length - 1, text.length); size > 0; size -= 1) {
          if (text.endsWith(form.slice(0, size))) {
            return size
          }
        }
        return 0
      }
      for (let seed = 1; seed <= 500; seed += 1) {
        const random = generator(seed)
        const word = (length: number) =>
          Array.from({ length }, () => random.pick(['a', 'b'] as const)).join('')
        const form = word(random.pick([2, 3, 5, 8])!)
        const text = word(random.pick([0, 1, 4, 9])!)
        assert.strictEqual(partialEnding(form, text), direct(form, text), `${form} in ${text}`)
      }
      assert.strictEqual(partialEnding('a', 'a'), 0)
    })

    test('each character of redacted text is traced to where it was printed', () => {
      const value = 'canary-value-1234'
      const redactor = new Redactor([{ value, label: 'TOKEN' }], ['/home/bench'])
      // A value found as printed, one found only with its quoting undone, and a home directory.
      for (const printed of [value, value.replaceAll('-', '\\\\u002d')]) {
        const raw = `a \\u20ac ${printed} b /home/bench/x c`
        const { text, rawStart } = redactor.redactTraced(raw)
        assert.strictEqual(text, 'a € [redacted: TOKEN] b ~/x c')
        const traced = (piece: string) => rawStart(text.indexOf(piece))
        assert.strictEqual(traced('€'), raw.indexOf('\\u20ac'))
        // Anywhere in a placeholder is the start of what it replaced.
        assert.strictEqual(traced('[redacted'), raw.indexOf(printed))
        assert.strictEqual(traced('TOKEN'), raw.indexOf(printed))
        assert.strictEqual(traced(' b '), raw.indexOf(' b '))
        assert.strictEqual(traced('~'), raw.indexOf('/home'))
        assert.strictEqual(traced('/x'), raw.indexOf('/x'))
        assert.strictEqual(traced(' c'), raw.length - 2)
        assert.strictEqual(rawStart(text.length), raw.length)
      }
    })

    const cut = (redactor: Redactor, raw: string) => {
      const kept = decodedWithStarts(raw)!
      return kept.text.slice(0, redactor.cutStart(raw, kept))
    }

    test('text is cut before its last unbroken token and a Bearer before that', () => {
      assert.strictEqual(cut(known(), 'all done tok'), 'all done ')
      assert.strictEqual(cut(known(), 'send Bearer tok'), 'send ')
      assert.strictEqual(cut(known(), 'finished. '), 'finished. ')
    })

    test('an ending that begins a known value is cut however it is broken', () => {
      assert.strictEqual(cut(known('two words here'), 'say two wor'), 'say ')
    })

    test('a complete secret the cut would split goes whole', () => {
      assert.strictEqual(cut(known('alpha beta'), 'say alpha beta'), 'say ')
    })
  })
})
