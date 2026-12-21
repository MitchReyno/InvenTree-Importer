import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'
import readability from '../tooling/eslint/readability.mjs'
import typedRules from '../tooling/eslint/typed-rules.mjs'
import { frontendUnitTestFiles, unitTestImportRule } from '../tooling/test-placement/eslint.mjs'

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
    files: ['src/components/ui/**/*.{ts,tsx}'],
    rules: {
      // The barrel re-exports these modules; importing it from inside ui/ could form a cycle.
      // Nested folders can reach that barrel as '..' or '../../ui', so those spellings are refused too.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            '#/components/ui',
            '#/components/ui/',
            '#/components/ui/index',
            '#/forms',
            '#/forms/',
            '#/forms/index',
            './index',
            '../index',
            '..',
            '../',
            '../../ui',
            '../../ui/',
            '../../ui/index',
          ].map((name) => ({
            name,
            message: 'Import the sibling module directly.',
          })),
          patterns: [
            {
              group: ['../*'],
              message: 'Import the sibling module directly.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/forms/**/*.{ts,tsx}'],
    rules: {
      // The barrels re-export these modules; importing one from inside forms/ could form a cycle.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            '#/components/ui',
            '#/components/ui/',
            '#/components/ui/index',
            '#/forms',
            '#/forms/',
            '#/forms/index',
            './index',
            '../index',
            '../forms',
            '../forms/',
            '../forms/index',
          ].map((name) => ({
            name,
            message: 'Import the sibling module directly.',
          })),
        },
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
