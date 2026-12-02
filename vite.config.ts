import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { productionBridge } from './server/plugin';

export default defineConfig({
  plugins: [react(), productionBridge()],
  // 127.0.0.1 only: Lumora is never reachable from another device on the network (see server/local-only.ts).
  server: { host: '127.0.0.1', port: 5173, strictPort: true, watch: { ignored: ['**/production/jobs/**', '**/test-results/**'] } },
  preview: { host: '127.0.0.1', strictPort: true },
});
