import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { MASTHEAD_MOTION_STORAGE_KEY } from './masthead-motion'

describe('masthead motion controller', () => {
  it('is set before first paint by the page script, under the same key', () => {
    const html = readFileSync(join(__dirname, '../../index.html'), 'utf8')

    expect(html).toContain(`localStorage.getItem('${MASTHEAD_MOTION_STORAGE_KEY}')`)
    expect(html).toContain('dataset.mastheadMotion')
  })
})
