import eslint from '@eslint/js';
import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['node_modules', 'dist', '.vitest', '.vercel', 'src/generated'] },
  eslint.configs.recommended,
  tseslint.configs.recommended,
  // Plain Node scripts: nothing type checks them, so ESLint has to know the globals.
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        AbortSignal: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
        URL: 'readonly',
      },
    },
  },
  // NOTE: do not enable `consistent-type-imports`. Its autofix turns `import { Foo }` into
  // `import type { Foo }`, which erases injected classes from the DI metadata (runtime-only failure).
  prettier,
);
