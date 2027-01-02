import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'
import readability from '../tooling/eslint/readability.mjs'
import typedRules from '../tooling/eslint/typed-rules.mjs'
import { frontendUnitTestFiles, unitTestImportRule } from '../tooling/test-placement/eslint.mjs'

// Fixtures owe no unit test and count towards no coverage, so nothing the app runs may live there.
const fixtureImports = {
  patterns: [
    {
      regex: '(^|/)fixtures(/|$)',
      message: 'Fixtures are for the proof pages and tests; move what the app needs out of them.',
    },
  ],
}

export default tseslint.config(
  { ignores: ['dist'] },
  readability,
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // That preset parses every file, including this config and the scripts. The editor loads
  // the root ESLint config in the same process, so the parser will not choose a root itself.
  {
    languageOptions: {
      parserOptions: { tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      // Omitting props from a rest spread names them without using them.
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: typedRules,
  },
  {
    files: frontendUnitTestFiles,
    rules: unitTestImportRule,
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    // Only the classic rules: the React Compiler rules in the plugin's preset assume the compiler.
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/**/fixtures/**'],
    rules: { 'no-restricted-imports': ['error', fixtureImports] },
  },
  {
    files: ['src/components/ui/**/*.{ts,tsx}', 'src/forms/**/*.{ts,tsx}'],
    rules: {
      // The barrels re-export these modules; importing one from inside either folder could form a cycle.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            '#/components/ui',
            '#/components/ui/index',
            '#/forms',
            '#/forms/index',
            './index',
            '../index',
          ].map((name) => ({
            name,
            message: 'Import the sibling module directly.',
          })),
          ...fixtureImports,
        },
      ],
    },
  },
  {
    files: ['src/**/*.tsx'],
    ignores: ['src/**/*.test.tsx', 'src/test/**', 'src/components/ui/LoadingImage.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...[
          'JSXOpeningElement[name.name="img"]',
          'MemberExpression[object.name="styled"][property.name="img"]',
        ].map((selector) => ({
          selector,
          message: 'Use LoadingImage, which shows a skeleton until the file loads.',
        })),
      ],
    },
  },
  {
    files: ['scripts/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
)
