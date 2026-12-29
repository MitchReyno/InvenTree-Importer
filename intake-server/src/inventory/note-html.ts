/** The title each note is given; InvenTree 1.7 requires one. */
export const STOCK_NOTE_TITLE = 'Import notes'
export const ORDER_NOTE_TITLE = 'Order notes'

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

function lineHtml(line: string) {
  // HTML collapses leading and repeated spaces, and InvenTree keeps this spelling of them.
  return line
    .replace(/[&<>]/gu, (character) => ESCAPES[character])
    .replace(/^ +| {2,}/gu, (spaces) => '&nbsp;'.repeat(spaces.length))
}

/**
 * Plain notes as the HTML an InvenTree 1.7 note holds: a blank line starts a paragraph, a line
 * break stays one. InvenTree stores this form as sent (`sequence_note_content_kept.json`).
 */
export function noteHtml(text: string) {
  return text
    .split(/\n{2,}/u)
    .map((paragraph) => `<p>${paragraph.split('\n').map(lineHtml).join('<br>')}</p>`)
    .join('')
}

/**
 * Whether InvenTree would change the note on save: it removes `expression(`, wherever it stands
 * (`sequence_note_content_changed.json`). The classes are the letters Python's `(?i)` also matches.
 */
export function noteWouldChange(text: string) {
  return /expre[sſ]{2}[iıİ]on[^\S\ufeff]*\(/iu.test(noteHtml(text))
}
