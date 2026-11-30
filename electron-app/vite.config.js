import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveBackendOrigin } from './backend-origin.mjs';
import { buildInfoDefine } from './build-info.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Injects the configured backend origin into the CSP meta tags of every HTML
// entry (dev server and build). With no override configured the resulting
// policy is byte-identical to V1 (http://localhost:4001).
const backendOriginHtmlPlugin = () => {
  const origin = resolveBackendOrigin(process.env);
  return {
    name: 'torwatch-backend-origin-csp',
    transformIndexHtml(html) {
      return html.split('__TORWATCH_BACKEND_ORIGIN__').join(origin);
    },
  };
};

export default defineConfig({
  base: './',
  define: buildInfoDefine(),
  plugins: [react(), backendOriginHtmlPlugin()],
  root: './src',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.resolve(__dirname, 'src/index.html'),
        playerControls: path.resolve(__dirname, 'src/player-controls.html'),
        setup: path.resolve(__dirname, 'src/setup.html'),
        startup: path.resolve(__dirname, 'src/startup.html'),
      },
    },
  },
  resolve: {
    alias: {
      // Remove @ alias pointing to Next.js - we're now fully standalone
      'next/navigation': path.resolve(__dirname, 'src/lib/next-navigation-adapter.ts'),
      'next/link': path.resolve(__dirname, 'src/lib/next-link-adapter.tsx'),
      'next/image': path.resolve(__dirname, 'src/lib/next-image-adapter.tsx'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  publicDir: false,
});



