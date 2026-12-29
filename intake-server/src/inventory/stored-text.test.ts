import { assert, describe, test } from 'vitest'
import { readsAsHtml } from './stored-text.ts'

describe('stored-text', () => {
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
