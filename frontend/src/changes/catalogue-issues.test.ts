import { expect, test } from 'vitest'
import {
  BATCH_ID,
  DRAFTS,
  catalogueBatch,
  catalogueIssues,
} from '#/components/changes/fixtures/catalogue-round'
import { issueDraftHref, issueText } from './catalogue-issues'

const [category, link] = catalogueIssues
const withoutDrafts = { ...catalogueBatch, catalogue_drafts: [] }

test('an issue about a template link names the two records it joins', () => {
  expect(issueText(catalogueBatch, link)).toBe(
    `${link.message} The link is Supply voltage in EPROM.`,
  )
  expect(issueText(catalogueBatch, category)).toBe(category.message)
  expect(issueText(withoutDrafts, link)).toBe(link.message)
})

test('an issue opens its draft until the draft is retired', () => {
  expect(issueDraftHref(catalogueBatch, category)).toBe(
    `#${BATCH_ID}/review/records/category/${encodeURIComponent(`draft:${DRAFTS.memory}`)}`,
  )
  expect(issueDraftHref(withoutDrafts, category)).toBeUndefined()
  expect(
    issueDraftHref(catalogueBatch, { code: 'a', message: 'A', lot_id: null, run_id: null }),
  ).toBeUndefined()
})
