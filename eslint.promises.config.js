// Rules that need type information, run by `make lint-promises`. They live apart from
// eslint.config.js because type information roughly doubles the memory that ESLint
// needs. The renderer is left out: its type program (React, xterm, shiki, mermaid) is
// the largest.
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/out/**', 'coverage/**', '**/node_modules/**'] },
  {
    // The main config checks the directives for its own rules, which this one lacks.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  {
    files: [
      'packages/*/src/**/*.ts',
      'packages/*/test/**/*.ts',
      'test/**/*.ts',
      'apps/desktop/src/{main,preload,shared,cli,speech}/**/*.ts',
      'apps/desktop/e2e/**/*.ts',
    ],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: [
          './packages/*/tsconfig.json',
          './apps/desktop/tsconfig.node.json',
          './test/tsconfig.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
);
