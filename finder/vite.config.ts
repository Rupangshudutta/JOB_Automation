import { defineConfig } from "vite";

// The browser app lives in src/web and is built into dist/web, which wrangler serves as static assets.
export default defineConfig({
  root: "src/web",
  publicDir: "public",
  // Relative asset paths, so the built guide also works when hosted outside the Worker.
  base: "./",
  build: {
    outDir: "../../dist/web",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: true,
    rollupOptions: {
      // Three pages: the app, the interactive guide (which runs the same core modules) and the privacy page.
      input: { index: "src/web/index.html", guide: "src/web/guide.html", privacy: "src/web/privacy.html" },
    },
  },
  server: {
    // `npm run dev:web` proxies the API to `wrangler dev` on port 8787.
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
});
