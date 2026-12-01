import { defineConfig } from "vite";
import { loadConfig } from "../../packages/shared/src/config.js";

const config = loadConfig();
export default defineConfig({
  server: {
    host: config.HOST,
    port: config.WEB_PORT,
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${config.API_PORT}`,
        rewrite: (path) => path.slice(4),
      },
      "/ws": { target: `ws://127.0.0.1:${config.GATEWAY_PORT}`, ws: true },
    },
  },
});
