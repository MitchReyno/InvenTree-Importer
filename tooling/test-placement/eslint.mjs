// Editor feedback for unit and policy tests: runtime imports that start processes or databases.
// The runtime guard (guard.mjs) is the authority; this only repeats its simplest case early.
const MESSAGE =
  'A unit or policy test must not start this. Move the test to integration, or fake the seam. See TESTING.md, "Placement".'

const RESTRICTED = ['node:child_process', 'child_process', 'pg', '@dbos-inc/dbos-sdk']

export const unitTestImportRule = {
  '@typescript-eslint/no-restricted-imports': [
    'error',
    { paths: RESTRICTED.map((name) => ({ name, message: MESSAGE, allowTypeImports: true })) },
  ],
}

/** The node:test packages' unit and policy files, relative to the repository root. */
export const nodeUnitTestFiles = [
  '{intake-server,contracts,media-decoder,test-kit}/tests/{unit,policy}/**/*.ts',
]

/** The frontend's unit, DOM-unit and policy files, relative to the frontend. */
export const frontendUnitTestFiles = ['src/**/*.test.ts']
