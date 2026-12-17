import rules from './intake-rules.cjs'

const { subjectPlacement } = rules

// Editor feedback for unit and policy tests: runtime imports that start processes or databases.
// The runtime guard (guard.mjs) is the authority; this only repeats its simplest case early.
const MESSAGE =
  'A unit or policy test must not start this. Move the test to integration, or fake the seam. See TESTING.md, "Placement".'

const RESTRICTED = ['node:child_process', 'child_process', 'pg', '@dbos-inc/dbos-sdk']

function importRule(names, extra = { paths: [], patterns: [] }) {
  const paths = names.map((name) => ({ name, message: MESSAGE, allowTypeImports: true }))
  return {
    '@typescript-eslint/no-restricted-imports': [
      'error',
      { paths: [...paths, ...extra.paths], patterns: extra.patterns },
    ],
  }
}
export const unitTestImportRule = importRule(RESTRICTED)
const INTAKE_RESTRICTED = RESTRICTED.filter((name) => name !== 'pg')

// The check's `unit-assembles-app`, for the editor: the server, and a route module's `register`
// functions. ESLint cannot follow support modules; the check does.
const APP_MESSAGE =
  'A unit or policy test must not assemble the HTTP app. Name the test `.integration.test.ts`. See intake-server/TESTING.md, "Layout and scripts".'
const APP_ASSEMBLY = {
  paths: [{ name: '#/api/server.ts', message: APP_MESSAGE, allowTypeImports: true }],
  patterns: [
    {
      regex: '(?:^|/)(?:[a-z-]+-)?routes\\.ts$',
      importNamePattern: '^register',
      message: APP_MESSAGE,
      allowTypeImports: true,
    },
  ],
}

export const intakeAppAssemblyRule = importRule(INTAKE_RESTRICTED, APP_ASSEMBLY)
export const intakeUnitRule = subjectPlacement
  ? intakeAppAssemblyRule
  : importRule(INTAKE_RESTRICTED)
export const intakeUnitFiles = [
  'intake-server/{src,tests}/**/!(*.integration|*.functional|*.functional.serial).test.ts',
]

/** The small packages' unit and policy files, relative to the repository root. */
export const nodeUnitTestFiles = [
  '{contracts,media-decoder,test-kit}/{src,tests}/**/!(*.contract|*.deep|*.integration|*.functional).test.ts',
]

/** The frontend's unit, DOM-unit and policy files, relative to the frontend. */
export const frontendUnitTestFiles = ['src/**/*.test.ts']
