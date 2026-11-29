import eslint from '@eslint/js';
import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['node_modules', 'dist', '.vitest', 'src/generated'] },
  eslint.configs.recommended,
  tseslint.configs.recommended,
  // NOTE: do not enable `consistent-type-imports`. Its autofix turns `import { Foo }` into
  // `import type { Foo }`, which erases injected classes from the DI metadata (runtime-only failure).
  prettier,
);
