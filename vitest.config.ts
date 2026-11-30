import { defineConfig } from 'vitest/config';
export default defineConfig({ define: { __APP_VERSION__: JSON.stringify('test') }, test: { include: ['tests/unit/**/*.test.ts'], environment: 'node', testTimeout: 60000 } });
