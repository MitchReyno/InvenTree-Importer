import { assert, describe, test } from 'vitest'
import { missingRoles, neededRoles } from './manifest.ts'

describe('role manifest', () => {
  const held = (roles: Record<string, string[]>) =>
    new Map(Object.entries(roles).map(([ruleset, names]) => [ruleset, new Set(names)]))
  const everything = ['view', 'add', 'change']
  const full = {
    part: everything,
    part_category: ['view', 'add'],
    stock: everything,
    stock_location: everything,
    purchase_order: everything,
  }

  test('reading needs only view, and writing needs both', () => {
    assert.isTrue(neededRoles(false).roles.every(([, permission]) => permission === 'view'))
    assert.includeDeepMembers([...neededRoles(true).roles], [...neededRoles(false).roles])
    assert.deepStrictEqual(missingRoles(held(full), neededRoles(true).roles), [])
  })

  test('writing takes part_category.add, for the categories and links a run creates', () => {
    const roles = held({ ...full, part_category: ['view'] })
    assert.deepStrictEqual(missingRoles(roles, neededRoles(true).roles), ['part_category.add'])
    assert.deepStrictEqual(missingRoles(roles, neededRoles(false).roles), [])
  })

  test('each missing role is named, one at a time', () => {
    for (const [ruleset, permission] of neededRoles(true).roles) {
      const names = full[ruleset as keyof typeof full].filter((name) => name !== permission)
      const roles = held({ ...full, [ruleset]: names })
      assert.deepStrictEqual(missingRoles(roles, neededRoles(true).roles), [
        `${ruleset}.${permission}`,
      ])
    }
    assert.strictEqual(missingRoles(held({}), neededRoles(false).roles).length, 5)
  })

  test('a check made for reading doesn’t count once approvals can write', () => {
    assert.notStrictEqual(neededRoles(true).set, neededRoles(false).set)
  })
})
