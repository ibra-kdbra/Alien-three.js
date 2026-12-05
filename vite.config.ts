import { defineConfig } from 'vite'

export default defineConfig({
  // Relative asset URLs, so the build runs from any static host, including
  // a GitHub Pages project site under /<repo>/
  base: './',
  server: {
    host: true
  }
})
