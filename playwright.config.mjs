import { defineConfig } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function resolveExecutablePath() {
  if (process.env.PW_CHROMIUM_PATH && fs.existsSync(process.env.PW_CHROMIUM_PATH)) {
    return process.env.PW_CHROMIUM_PATH;
  }
  // In CI, prefer Playwright's own installed browser (`npx playwright install --with-deps chromium`)
  if (process.env.CI) {
    return undefined;
  }
  const candidates = [
    path.join(
      os.homedir(),
      ".cache/puppeteer/chrome/linux-158.0.8127.88/chrome-linux64/chrome",
    ),
    "/usr/local/bin/google-chrome",
  ];

  return candidates.find(candidate => fs.existsSync(candidate));
}

const executablePath = resolveExecutablePath();
const authStatePath = path.resolve(".auth/waze.json");
const useSavedAuth = process.env.WAZE_USE_SAVED_AUTH === "1" && fs.existsSync(authStatePath);

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI
    ? [["github"], ["list"], ["html", { open: "never" }]]
    : [["list"]],
  use: {
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
    video: "on",
    ...(useSavedAuth ? { storageState: authStatePath } : {}),
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
});
