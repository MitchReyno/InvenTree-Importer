// Editor feedback for unit and policy tests: runtime imports that start processes or databases.
// The runtime guard (guard.mjs) is the authority; this only repeats its simplest case early.
const MESSAGE =
  'A unit or policy test must not start this. Move the test to integration, or fake the seam. See TESTING.md, "Placement".'

const RESTRICTED = ['node:child_process', 'child_process', 'pg', '@dbos-inc/dbos-sdk']

function importRule(names) {
  return {
    '@typescript-eslint/no-restricted-imports': [
      'error',
      { paths: names.map((name) => ({ name, message: MESSAGE, allowTypeImports: true })) },
    ],
  }
}
export const unitTestImportRule = importRule(RESTRICTED)
export const intakeUnitRule = importRule(RESTRICTED.filter((name) => name !== 'pg'))
export const intakeUnitFiles = [
  'intake-server/tests/{unit,policy}/**/*.ts',
  'intake-server/{src,tests}/**/!(*.integration|*.functional|*.functional.serial).test.ts',
]

/** The node:test packages' unit and policy files, relative to the repository root. */
export const nodeUnitTestFiles = ['{contracts,media-decoder,test-kit}/tests/{unit,policy}/**/*.ts']

/** The frontend's unit, DOM-unit and policy files, relative to the frontend. */
export const frontendUnitTestFiles = ['src/**/*.test.ts']
