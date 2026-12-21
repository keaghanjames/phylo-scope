import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { execSync } from 'node:child_process'

// Build stamp shown in the app header, so it's easy to confirm which version is running
let build = 'dev'
try { build = execSync('git rev-parse --short HEAD').toString().trim() } catch { /* not a git checkout */ }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: "/phylo-scope/",
  define: { __PHYLOSCOPE_BUILD__: JSON.stringify(build) },
})
