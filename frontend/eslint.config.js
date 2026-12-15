import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

import readability from '../tooling/eslint/readability.mjs'
import typedRules from '../tooling/eslint/typed-rules.mjs'
import { frontendUnitTestFiles, unitTestImportRule } from '../tooling/test-placement/eslint.mjs'

export default tseslint.config(
  { ignores: ['dist'] },
  readability,
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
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
