import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// A static single-page app: `npm run build` writes dist/, served by any web server. Its
// configuration is the VITE_* variables of .env.example: read from the environment and .env files
// when it is built (scripts/dev-stack.sh writes .env.local for the local devnet), and overridden
// by public/config.env, an env file that the server of a released build replaces.
export default defineConfig({
  // relative asset URLs: the page works at a domain root and under a path (GitHub Pages: /<repo>/)
  base: './',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 5173, strictPort: true },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
