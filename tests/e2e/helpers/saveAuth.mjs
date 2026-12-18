import { chromium } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ENV_PATH = path.resolve(".env");
const AUTH_STATE_PATH = path.resolve(".auth/waze.json");

function loadDotEnv() {
  if (!fs.existsSync(ENV_PATH)) return;
  for (const rawLine of fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith("\"") && val.endsWith("\"")) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

function resolveExecutablePath() {
  const candidates = [
    process.env.PW_CHROMIUM_PATH,
    path.join(os.homedir(), ".cache/puppeteer/chrome/linux-158.0.8127.88/chrome-linux64/chrome"),
    "/usr/local/bin/google-chrome",
  ].filter(Boolean);
  return candidates.find(c => fs.existsSync(c));
}

loadDotEnv();

if (!process.env.WAZE_USERNAME || !process.env.WAZE_PASSWORD) {
  console.error("Missing WAZE_USERNAME or WAZE_PASSWORD in .env");
  process.exit(1);
}

const executablePath = resolveExecutablePath();
const browser = await chromium.launch({
  headless: false,
  ...(executablePath ? { executablePath } : {}),
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

try {
  await page.goto("https://www.waze.com/en/editor/?env=row", { waitUntil: "domcontentloaded" });

  const authIframeSelector = "iframe:not([src*='recaptcha']):visible";
  await page.locator(authIframeSelector).first().waitFor({ state: "visible", timeout: 30_000 });
  const frame = page.frameLocator(authIframeSelector).first();

  // Dismiss cookie banner inside iframe if present
  const cookieBtn = frame.getByRole("button", { name: /Got it|Accept|Verstanden/i }).first();
  if (await cookieBtn.isVisible().catch(() => false)) {
    await cookieBtn.click().catch(() => {});
  }

  const userField = frame.locator("input[name='username'], input[type='text'], input[type='email']").first();
  const passField = frame.locator("input[name='password'], input[type='password']").first();
  await userField.waitFor({ state: "visible", timeout: 30_000 });
  await userField.click();
  await userField.fill(process.env.WAZE_USERNAME);
  await passField.click();
  await passField.fill(process.env.WAZE_PASSWORD);

  const signInBtn = frame.getByRole("button", { name: /Sign in|Log in|Anmelden/i }).first();
  await signInBtn.click();

  console.log("Browser window opened and credentials filled. Complete the reCAPTCHA + 2FA code (or scan the QR code) in the window — it will save .auth/waze.json and close automatically once logged in.");
  await page.waitForFunction(() => Boolean(window.W?.loginManager?.user), null, { timeout: 300_000 });
  const username = await page.evaluate(() => window.W?.loginManager?.user?.attributes?.userName || "authenticated");
  fs.mkdirSync(path.dirname(AUTH_STATE_PATH), { recursive: true });
  await context.storageState({ path: AUTH_STATE_PATH });
  console.log(`AUTH_SUCCESS: Logged in as ${username} and saved session to ${AUTH_STATE_PATH}`);
} finally {
  await browser.close();
}
