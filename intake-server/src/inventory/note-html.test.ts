import { assert, describe, test } from 'vitest'
import { recordingsOf } from '#test/support/inventree-recordings.ts'
import { noteHtml, noteWouldChange } from './note-html.ts'

const { sequenceNamed } = recordingsOf('1.7.8')

const content = (body: unknown) => (body as { content: string }).content

describe('note-html', () => {
  test('text becomes the HTML InvenTree 1.7 was recorded keeping as sent', () => {
    const texts = [
      'one\n\ntwo\nthree',
      'a  b   c\n    d',
      'If<Imax & Vr > 5 V, 100 Ω ±5%',
      '&amp; &lt;b&gt; &nbsp; &#39;',
      '<b>x</b><script>y</script>',
      '"a" \'b\' “c”',
      '{{ x }} {% y %} ${z}',
      'javascript:alert(1) https://example.invalid/?a=1&b=2',
      'é 😀 μ µ',
      'Expression  (1)',
      'trailing \nb ',
    ]
    const { steps } = sequenceNamed('sequence_note_content_kept')
    const sent = texts.map(noteHtml)
    assert.deepEqual(
      sent,
      steps.map(({ request }) => content(request.body)),
    )
    assert.deepEqual(
      sent,
      steps.map(({ response }) => content(response.body)),
    )
    assert.isFalse(texts.some(noteWouldChange))
  })

  test('no character takes more than six, so the longest notes fit InvenTree’s limit', () => {
    for (const character of ['&', '<', ' ', '\n', '😀']) {
      const longest = `a${character.repeat(8216)}b`
      assert.isAtMost([...noteHtml(longest)].length, 49_310, character)
    }
  })

  test('text InvenTree would remove is found in any case, inside a word or before a space', () => {
    for (const text of [
      'expression(1)',
      'regexpression(2)',
      'EXPRESSION (3)',
      'a\nexpreſsıon(4)',
    ]) {
      assert.isTrue(noteWouldChange(text), text)
    }
    for (const text of ['expression 1', 'expres sion(1)', 'expression\u200b(1)']) {
      assert.isFalse(noteWouldChange(text), text)
    }
  })
})
