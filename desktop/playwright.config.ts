import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  timeout: 30000,
  use: { viewport: { width: 1280, height: 900 }, headless: true },
  projects: [
    { name: "production", use: { baseURL: "http://127.0.0.1:4321" } },
    { name: "development", use: { baseURL: "http://127.0.0.1:4322" } },
  ],
  webServer: [
    {
      command: "npx tsx tests/start-web.ts",
      url: "http://127.0.0.1:4321/api/health",
      reuseExistingServer: false,
      timeout: 30000,
    },
    {
      command: "npx tsx tests/start-web.ts --dev",
      url: "http://127.0.0.1:4322/api/health",
      reuseExistingServer: false,
      timeout: 30000,
    },
  ],
  outputDir: process.env.TEMP + "/course-web-playwright-results",
});
