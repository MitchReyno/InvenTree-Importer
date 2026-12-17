import { assert as chaiAssert } from 'vitest'

type AssertMessage = string | Error

/**
 * Vitest's assert, typed the way `node:assert/strict` was.
 *
 * Chai types `strictEqual` and `deepEqual` as the same `T` on both sides and does not narrow.
 * Strict `deepEqual` is `deepStrictEqual`, which narrows to the expected value, and `strictEqual`
 * narrows a discriminant. These functions keep that, and the calls still run Chai.
 */
function assert(value: unknown, message?: AssertMessage): asserts value {
  chaiAssert(value, message as string | undefined)
}

// An intersection or a mapped type drops `asserts` signatures, and this value is also callable.
// eslint-disable-next-line @typescript-eslint/no-namespace -- keeps those signatures on the callable export
namespace assert {
  export function ok(value: unknown, message?: AssertMessage): asserts value {
    chaiAssert.ok(value, message as string | undefined)
  }

  export function strictEqual<T>(
    actual: unknown,
    expected: T,
    message?: AssertMessage,
  ): asserts actual is T {
    chaiAssert.strictEqual(actual as T, expected, message as string | undefined)
  }

  export function deepEqual<T>(
    actual: unknown,
    expected: T,
    message?: AssertMessage,
  ): asserts actual is T {
    chaiAssert.deepEqual(actual as T, expected, message as string | undefined)
  }

  export function deepStrictEqual<T>(
    actual: unknown,
    expected: T,
    message?: AssertMessage,
  ): asserts actual is T {
    chaiAssert.deepStrictEqual(actual as T, expected, message as string | undefined)
  }

  export function notStrictEqual(
    actual: unknown,
    expected: unknown,
    message?: AssertMessage,
  ): void {
    chaiAssert.notStrictEqual(actual as never, expected as never, message as string | undefined)
  }

  export function notDeepEqual(actual: unknown, expected: unknown, message?: AssertMessage): void {
    chaiAssert.notDeepEqual(actual as never, expected as never, message as string | undefined)
  }

  export const containSubset = chaiAssert.containSubset

  export const doesNotThrow = chaiAssert.doesNotThrow

  export function fail(message?: AssertMessage): never {
    chaiAssert.fail(message as string | undefined)
  }

  export const match = chaiAssert.match

  export const notMatch = chaiAssert.notMatch

  export const throws = chaiAssert.throws
}

export { assert }
