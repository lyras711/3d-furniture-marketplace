import { defineConfig } from '@playwright/test'

export default defineConfig({
  // Git worktrees under .claude hold older copies of these tests.
  testIgnore: ['**/.claude/**', '**/node_modules/**'],
  workers: 1,
  use: { actionTimeout: 12_000 },
})
