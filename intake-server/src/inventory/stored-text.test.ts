import { assert, describe, test } from 'vitest'
import { readsAsHtml, storedText } from './stored-text.ts'

describe('stored-text', () => {
  test('cleans text as InvenTree does, keeping line breaks only in notes', () => {
    assert.strictEqual(storedText('  94\n0\u20022\u200e '), '940\u20022')
    assert.strictEqual(storedText('a\tb'), 'a b')
    assert.strictEqual(storedText(' one\r\n\ttwo\u0000 \n', true), 'one\n    two')
    assert.strictEqual(storedText('10\u00a0V'), '10 V')
    assert.strictEqual(storedText('one  \n two\u00a0\nthree', true), 'one\n two\nthree')
  })

  // Each was run through nh3, the filter `strip_html_tags` uses.
  test('names the text InvenTree refuses as HTML, and no ordinary comparison', () => {
    for (const text of [
      'a<b',
      'a</b',
      'a<!x',
      'a<?x',
      '&copy;',
      '&amp;',
      '&#176',
      '&#xB0;',
      '25&degC',
      'series&parallel',
    ]) {
      assert.isTrue(readsAsHtml(text), text)
    }
    for (const text of [
      'a< b',
      'a<5',
      'a<=b',
      'a<-b',
      'a>b',
      'R&D',
      'AT&T; x',
      'black&white',
      'series & parallel',
      '10 µF ±5%',
    ]) {
      assert.isFalse(readsAsHtml(text), text)
    }
  })
})
