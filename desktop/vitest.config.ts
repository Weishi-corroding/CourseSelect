import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
export default defineConfig({ resolve: { alias: { 'react-dom': resolve('node_modules/react-dom'), react: resolve('node_modules/react') } }, test: { include: ['tests/**/*.test.ts'], fileParallelism: false } });
