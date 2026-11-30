// Run from the repository root: npm run lint. The rules are few on purpose:
// each one is here because it catches a mistake the compiler does not.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

const root = new URL('../..', import.meta.url).pathname;

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/out/**',
      '**/release/**',
      '**/test-results/**',
      '**/resources/**',
      'packages/core/drizzle/**',
      'tools/**',
      '**/*.cjs',
      // The measurement harnesses the type check leaves out as well.
      'apps/desktop/tests/wake-trial/**',
      'apps/desktop/tests/listen-trial/page/**',
      'apps/desktop/tests/interrupt-trial/listen/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // An initial value that is always written over is harmless, and giving one is the habit here.
      'no-useless-assignment': 'off',
    },
  },
  {
    // A test may declare its harness first and set it once, because the script it
    // hands over reads the harness; the rule would have that made a const, which
    // could then be read before it exists.
    files: ['**/tests/**'],
    rules: { 'prefer-const': 'off' },
  },
  {
    // The build scripts are plain Node programs.
    files: ['**/*.mjs'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly', URL: 'readonly', fetch: 'readonly', Buffer: 'readonly' },
    },
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      // A name that starts with an underscore is left unused on purpose.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      // Not failures: a list of where the next clean-up is worth most.
      complexity: ['warn', 25],
    },
  },
  {
    // Rules that need types are run on the shipped source, where a dropped promise or a missed case matters.
    files: ['packages/*/src/**/*.ts', 'apps/desktop/src/**/*.ts', 'apps/desktop/src/**/*.tsx'],
    languageOptions: {
      parserOptions: { project: ['tsconfig.node.json', 'tsconfig.web.json'], tsconfigRootDir: root },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
    },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.tsx', 'apps/desktop/src/renderer/**/*.ts'],
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
  },
);
