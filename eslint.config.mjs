// Lint for server, shared, ai, evals and e2e. The app has its own: frontend/eslint.config.js.
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      // Not linted from here.
      'frontend/**',
      'infra/**',
      'docs/**',
      '.claude/**',
      // Built, generated or private.
      '**/dist/**',
      'server/drizzle/**',
      'ai/work/**',
      'ai/out/**',
      'ai/panels/data/**',
      'ai/panels/model/**',
      'evals/voice/.files/**',
      'evals/voice/out/**',
      'voice-clips/**',
      'e2e/.out/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      // A name that starts with _ is left unused on purpose, as is one taken out of a ...rest.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
  {
    // The rules that need types: a promise nobody looks after.
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        // node:test's own calls return a promise the runner looks after.
        { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] }] },
      ],
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  },
  {
    // The vendored agent loop (THIRD_PARTY.md) types its tools' arguments as any, on purpose.
    files: ['ai/pi/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
    },
  },
  {
    // Tests read whatever JSON an answer holds, and pass stand-ins with only the parts they use.
    files: ['server/test/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
)
