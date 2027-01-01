import globals from 'globals'
import suites from './tooling/test-placement/suites.mjs'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'
import readability from './tooling/eslint/readability.mjs'
import typedRules from './tooling/eslint/typed-rules.mjs'
import dataLayerConfig from './tooling/eslint/data-layer.mjs'
import clockConfig from './tooling/eslint/clock.mjs'
import {
  intakeUnitFiles,
  intakeUnitRule,
  nodeUnitTestFiles,
  unitTestImportRule,
} from './tooling/test-placement/eslint.mjs'

const frontendSources = ['frontend/src/**/*.{ts,tsx}']
// Plain JavaScript run by Node: the dev launcher, its tests and other repository tools.
const toolingScripts = [
  'tooling/**/*.cjs',
  'intake-server/scripts/**/*.cjs',
  'test-kit/scripts/**/*.cjs',
]
const toolingModules = ['tooling/**/*.mjs', 'intake-server/scripts/**/*.mjs']
// The frontend lints itself through frontend/eslint.config.js; these packages have no config of their own.
const packageSources = [
  'intake-server/src/**/*.ts',
  'media-decoder/src/**/*.ts',
  'contracts/src/**/*.ts',
  'test-kit/src/**/*.ts',
]

// Tests beside the source keep the test rules, not the source rules.
const packageTests = ['{intake-server,media-decoder,contracts,test-kit}/src/**/*.test.ts']
// The app image excludes test support and fixtures, so only the door to the mock InvenTree may
// import them. A relative path into `tests/` counts like the alias.
const TEST_SUPPORT_PATH = '^(?:#test|\\.{1,2}/(?:.*/)?tests)/'
const testSupportPathInSelector = TEST_SUPPORT_PATH.replaceAll('/', '\\u002f')
export const testSupportAllowed = ['intake-server/src/dev/fake-inventory.ts']
export const testSupportImports = { patterns: [{ regex: TEST_SUPPORT_PATH }] }
export const testSupportSyntax = [
  {
    selector: `ImportExpression[source.value=/${testSupportPathInSelector}/], ImportExpression[source.quasis.0.value.cooked=/${testSupportPathInSelector}/]`,
    message: 'The app image excludes test support and fixtures.',
  },
]
export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/generated/**',
      '**/vectors/**',
      '**/fixtures/**',
      '**/migrations/**',
      '**/.temp/**',
      'backend/**',
      'spikes/**',
      'openspec/changes/**/spikes/**',
      'docs/**',
      '.agents/**',
      '.claude/**',
      '.codex/**',
      '.amp/**',
    ],
  },
  // The editor loads every eslint.config.* in one process. typescript-eslint then
  // will not guess which directory is tsconfigRootDir, so set this config's own.
  {
    files: [
      ...frontendSources,
      ...packageSources,
      'intake-server/tests/**/*.test.ts',
      ...nodeUnitTestFiles,
    ],
    languageOptions: {
      parserOptions: { tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    ...readability,
    ignores: packageTests,
    files: [...frontendSources, ...packageSources],
  },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: [...frontendSources, ...packageSources],
    // Frontend lint applies these rules itself; here they would only repeat it.
    ignores: config.rules ? [...frontendSources, ...packageTests] : packageTests,
  })),
  {
    files: ['intake-server/src/**/*.ts'],
    ignores: [...packageTests, ...testSupportAllowed],
    rules: {
      'no-restricted-imports': ['error', testSupportImports],
      'no-restricted-syntax': ['error', ...testSupportSyntax],
    },
  },
  // Time is read through the process-wide clock: intake-server/clock-rule.json lists the entry
  // points that install it.
  ...clockConfig(import.meta.dirname, {
    imports: testSupportImports,
    syntax: testSupportSyntax,
    withoutThem: testSupportAllowed,
  }),
  {
    files: packageSources,
    ignores: packageTests,
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      ...typedRules,
      // TypeScript's noUnusedLocals already reports unused names; these options let rest siblings
      // and `_` names pass.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { ignoreRestSiblings: true, varsIgnorePattern: '^_', argsIgnorePattern: '^_' },
      ],
    },
  },
  // Services and repositories: which layer may import which, from intake-server/table-ownership.json.
  ...dataLayerConfig(import.meta.dirname),
  // An undefined name in plain JavaScript only fails when that line runs, so catch it here.
  {
    files: toolingScripts,
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules: { 'no-undef': 'error' },
  },
  {
    files: toolingModules,
    languageOptions: { sourceType: 'module', globals: globals.nodeBuiltin },
    rules: { 'no-undef': 'error' },
  },
  {
    files: ['intake-server/{src,tests}/**/*.test.ts'],
    plugins: { intake: { rules: { suites } } },
    rules: { 'intake/suites': 'error' },
    languageOptions: { parser: tseslint.parser },
  },
  {
    // Tests beside source take none of the source rules, so nothing else gives them a parser.
    files: ['{contracts,media-decoder,test-kit}/{src,tests}/**/*.test.ts'],
    languageOptions: { parser: tseslint.parser },
  },
  {
    files: intakeUnitFiles,
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: intakeUnitRule,
  },
  {
    files: nodeUnitTestFiles,
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: unitTestImportRule,
  },
  {
    // Frontend lint owns its rules and reports unused disables; knowing the plugins here keeps its
    // justified disable comments valid.
    files: frontendSources,
    plugins: { 'react-hooks': reactHooks },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
]
