import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from "@tailwindcss/vite";
import {apiPlugin} from "./server/vite-plugin.ts";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), apiPlugin()],
  // sqlite-wasm loads its .wasm relative to itself; pre-bundling breaks that path.
  optimizeDeps: {exclude: ['@sqlite.org/sqlite-wasm']},
  // The db worker imports modules, so it must be built as an ES module worker.
  worker: {format: 'es'},
})
