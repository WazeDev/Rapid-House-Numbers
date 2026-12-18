import fs from "node:fs";
import path from "node:path";

const SCRIPT_PATH = path.resolve("RapidHouseNumbers.js");
const ENV_PATH = path.resolve(".env");
const AUTH_STATE_PATH = path.resolve(".auth/waze.json");

function loadDotEnv() {
  if (!fs.existsSync(ENV_PATH)) return;
  const lines = fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith("\"") && val.endsWith("\""))
      || (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}
loadDotEnv();

export function hasWazeCredentials() {
  return process.env.WAZE_USE_SAVED_AUTH === "1" && fs.existsSync(AUTH_STATE_PATH);
}

export function readScriptSource() {
  return fs.readFileSync(SCRIPT_PATH, "utf8");
}

export function readScriptMetadata() {
  const source = readScriptSource();
  const name = source.match(/\/\/\s*@name\s+(.+)/)?.[1]?.trim() || "WME Rapid House Numbers";
  const version = source.match(/\/\/\s*@version\s+(.+)/)?.[1]?.trim() || "3.4.0";
  return { name, version };
}

// Dense unlocked residential streets per WME server shard for Practice Mode testing
export const PRACTICE_COORDS = {
  row: { lon: 13.4285, lat: 52.5170, zoomLevel: 18 },   // Berlin, Germany
  usa: { lon: -97.7312, lat: 30.3052, zoomLevel: 18 }, // Austin, TX (Hyde Park)
  il: { lon: 34.7818, lat: 32.0853, zoomLevel: 18 },   // Tel Aviv, Israel
};

export const PRACTICE_WME_URL = "https://www.waze.com/en/editor/";

export function getTargetWmeUrl() {
  const envParam = process.env.WAZE_PRACTICE_ENV ? `env=${encodeURIComponent(process.env.WAZE_PRACTICE_ENV)}` : "";
  if (process.env.WAZE_TEST_LON && process.env.WAZE_TEST_LAT) {
    const query = [envParam, `lon=${process.env.WAZE_TEST_LON}`, `lat=${process.env.WAZE_TEST_LAT}`, "zoomLevel=18"]
      .filter(Boolean)
      .join("&");
    return `https://www.waze.com/en/editor/?${query}`;
  }
  if (hasWazeCredentials()) {
    // Let WME open at the logged-in user's own editable area
    return envParam ? `https://www.waze.com/en/editor/?${envParam}` : PRACTICE_WME_URL;
  }
  return envParam ? `https://www.waze.com/en/editor/?${envParam}` : PRACTICE_WME_URL;
}

export const DEFAULT_WME_URL = getTargetWmeUrl();

export async function installUserscriptShims(page, { initialConfig = null } = {}) {
  const { name, version } = readScriptMetadata();

  // Safety guard: never allow any test (especially in logged-in mode) to save map edits to live Waze
  await page.route(/\/Descartes.*\/Save|\/MapServer.*\/save/i, route => route.abort());
  page.on("dialog", dialog => dialog.accept().catch(() => {}));

  // Restore cached login cookies into context if available
  if (hasWazeCredentials() && fs.existsSync(AUTH_STATE_PATH)) {
    try {
      const saved = JSON.parse(fs.readFileSync(AUTH_STATE_PATH, "utf8"));
      if (Array.isArray(saved.cookies) && saved.cookies.length) {
        await page.context().addCookies(saved.cookies);
      }
    } catch {
      // Ignore corrupt cache and re-authenticate
    }
  }

  await page.addInitScript(({ scriptName, scriptVersion, seedConfig }) => {
    window.__rhnUpdateCalls = [];
    window.GM_info = {
      script: {
        name: scriptName,
        version: scriptVersion,
      },
    };
    window.GM_addStyle = css => {
      const style = document.createElement("style");
      style.setAttribute("data-rhn-style", "true");
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);
      return style;
    };
    window.WazeWrap = {
      Ready: true,
      Interface: {
        ShowScriptUpdate(...args) {
          window.__rhnUpdateCalls.push(args);
        },
      },
    };

    if (!window.sessionStorage.getItem("__rhn_seeded")) {
      if (seedConfig) {
        window.localStorage.setItem("rapidHN", JSON.stringify(seedConfig));
      } else {
        window.localStorage.removeItem("rapidHN");
      }
      window.sessionStorage.setItem("__rhn_seeded", "1");
    }
  }, {
    scriptName: name,
    scriptVersion: version,
    seedConfig: initialConfig,
  });
}

export async function enterPracticeModeAndWaitReady(page, url = getTargetWmeUrl()) {
  if (url !== null) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
  }

  if (hasWazeCredentials()) {
    await loginAndWaitWmeReady(page);
  } else {
    // Wait for either the "Try Practice Mode" / "Practice Mode" link OR already-ready editor
    const practiceBtn = page.getByRole("link", {
      name: /Try Practice Mode|Practice Mode|Versuche den Übungs-?Modus/i,
    }).or(
      page.getByRole("button", { name: /Try Practice Mode|Practice Mode|Versuche den Übungs-?Modus/i }),
    ).first();

    const alreadyReadyPromise = page.waitForFunction(
      () => Boolean(
        window.getWmeSdk
        && window.SDK_INITIALIZED
        && window.$
        && document.querySelector("#segment-edit-general, .practice-mode-banner"),
      ),
      null,
      { timeout: 45_000 },
    ).then(() => "ready");

    const splashPromise = practiceBtn.waitFor({ state: "visible", timeout: 45_000 })
      .then(() => "splash");

    const mode = await Promise.race([alreadyReadyPromise, splashPromise]);
    if (mode === "splash" || await practiceBtn.isVisible().catch(() => false)) {
      await practiceBtn.click();
    }

    await page.waitForFunction(
      () => Boolean(window.SDK_INITIALIZED && window.getWmeSdk && window.$ && document.querySelector("#WazeMap")),
      null,
      { timeout: 45_000 },
    );

    const hasExplicitCoords = Boolean(
      (process.env.WAZE_TEST_LON && process.env.WAZE_TEST_LAT)
      || (url && /[?&](lon|lat)=/i.test(url)),
    );
    const envOverride = process.env.WAZE_PRACTICE_ENV || "";

    const centerAndWaitForSegments = async (waitMs) => {
      return page.evaluate(async ({ coordsByEnv, skipRecenter, preferredEnv, timeoutMs }) => {
        await window.SDK_INITIALIZED;
        const probe = window.getWmeSdk({
          scriptId: "rhn_e2e_waiter",
          scriptName: "RHN E2E Waiter",
        });

        const detectShard = () => {
          const regionCode = String(probe.Settings?.getRegionCode?.() || "").toLowerCase();
          if (coordsByEnv[regionCode]) return regionCode;
          const apiBase = String(window.W?.Config?.api_base || "").toLowerCase();
          if (apiBase.includes("row-descartes")) return "row";
          if (apiBase.includes("il-descartes")) return "il";
          if (apiBase.includes("descartes")) return "usa";
          const urlEnv = new URLSearchParams(window.location.search).get("env")?.toLowerCase();
          if (urlEnv && coordsByEnv[urlEnv]) return urlEnv;
          const override = preferredEnv.toLowerCase();
          if (override && coordsByEnv[override]) return override;
          return "row";
        };

        if (!skipRecenter) {
          const shard = detectShard();
          const target = coordsByEnv[shard] || coordsByEnv.row;
          probe.Map.setMapCenter({ lonLat: { lon: target.lon, lat: target.lat } });
          probe.Map.setZoomLevel({ zoomLevel: target.zoomLevel });
        }

        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          if (probe.DataModel.Segments.getAll().length > 0) return true;
          const hasSwitchBanner = [...document.querySelectorAll("button, a, wz-button")].some(
            el => /Switch now|Jetzt wechseln/i.test(el.textContent || ""),
          );
          if (hasSwitchBanner) return false;
          await new Promise(r => setTimeout(r, 250));
        }
        return probe.DataModel.Segments.getAll().length > 0;
      }, {
        coordsByEnv: PRACTICE_COORDS,
        skipRecenter: hasExplicitCoords,
        preferredEnv: envOverride,
        timeoutMs: waitMs,
      });
    };

    // Wait for segments on the active shard; if a server-environment switch prompt appears, follow it
    let loaded = await centerAndWaitForSegments(10_000);
    if (!loaded) {
      const switchServerBtn = page.locator("button, a, wz-button")
        .filter({ hasText: /Switch now|Jetzt wechseln/i })
        .first();

      if (await switchServerBtn.isVisible().catch(() => false)) {
        await switchServerBtn.click();
        await page.waitForFunction(
          () => Boolean(window.SDK_INITIALIZED && window.getWmeSdk && window.$ && document.querySelector("#WazeMap")),
          null,
          { timeout: 45_000 },
        );
      }
      // After switching server environment (manual or automatic reload), re-enter Practice Mode if WME returned to splash
      if (await practiceBtn.isVisible().catch(() => false)) {
        await practiceBtn.click();
        await page.waitForFunction(
          () => Boolean(window.SDK_INITIALIZED && window.getWmeSdk && window.$ && document.querySelector("#WazeMap")),
          null,
          { timeout: 45_000 },
        );
      }
      await centerAndWaitForSegments(20_000);
    }
  }

  // Dismiss any onboarding/tutorial overlay if present
  const dismissSelectors = [
    "wz-dialog .close-button",
    "button[aria-label='Close']",
    "button:has-text('Skip')",
    "button:has-text('Got it')",
  ];
  for (const sel of dismissSelectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible().catch(() => false)) {
      await el.click().catch(() => {});
    }
  }
}

async function loginAndWaitWmeReady(page) {
  // Check if already logged in (via cached cookies) or if the login iframe is displayed
  const authIframeSelector = "iframe:not([src*='recaptcha']):visible";
  const loginIframeLocator = page.locator(authIframeSelector).first();

  const alreadyLoggedIn = page.waitForFunction(
    () => Boolean(window.SDK_INITIALIZED && window.getWmeSdk && window.W?.loginManager?.user),
    null,
    { timeout: 45_000 },
  ).then(() => "logged_in");

  const needsLogin = loginIframeLocator.waitFor({ state: "visible", timeout: 45_000 })
    .then(() => "login_iframe");

  const status = await Promise.race([alreadyLoggedIn, needsLogin]);

  if (status === "login_iframe" && !(await page.evaluate(() => Boolean(window.W?.loginManager?.user)).catch(() => false))) {
    const frame = page.frameLocator(authIframeSelector).first();
    const userField = frame.getByRole("textbox").first();
    const passField = frame.locator("input[type='password']").first();
    await userField.waitFor({ state: "visible", timeout: 20_000 });
    await userField.fill(process.env.WAZE_USERNAME);
    await passField.fill(process.env.WAZE_PASSWORD);

    const signInBtn = frame.getByRole("button", { name: /Sign in|Log in|Anmelden/i }).first();
    await signInBtn.click();

    // Detect if a CAPTCHA / anti-bot challenge or 2FA blocks login (never bypass per guidelines)
    const loginOutcome = await Promise.race([
      page.waitForFunction(() => Boolean(window.W?.loginManager?.user), null, { timeout: 30_000 }).then(() => "ok"),
      frame.locator("iframe[src*='recaptcha'][src*='bframe'], [class*='captcha']").first()
        .waitFor({ state: "visible", timeout: 30_000 }).then(() => "captcha"),
    ]).catch(() => "timeout");

    if (loginOutcome === "captcha") {
      throw new Error("Waze login triggered a CAPTCHA challenge. Run once with `npm run test:headed` to complete login interactively.");
    }
    if (loginOutcome !== "ok") {
      throw new Error("Waze login did not complete within 30s (check WAZE_USERNAME/WAZE_PASSWORD or 2FA prompt).");
    }

    fs.mkdirSync(path.dirname(AUTH_STATE_PATH), { recursive: true });
    await page.context().storageState({ path: AUTH_STATE_PATH });
  }

  // Wait for genuine WME SDK wme-ready (no Practice Mode shim!) and zoom into street level
  await page.waitForFunction(
    () => Boolean(window.SDK_INITIALIZED && window.getWmeSdk && window.$ && document.querySelector("#WazeMap")),
    null,
    { timeout: 45_000 },
  );

  await page.evaluate(async () => {
    await window.SDK_INITIALIZED;
    const sdk = window.getWmeSdk({
      scriptId: "rhn_e2e_login_waiter",
      scriptName: "RHN E2E Login Waiter",
    });
    if (!sdk.State.isReady()) {
      await sdk.Events.once({ eventName: "wme-ready" });
    }
    if (sdk.Map.getZoomLevel() < 18) {
      sdk.Map.setZoomLevel({ zoomLevel: 18 });
    }
    const start = Date.now();
    while (Date.now() - start < 20_000) {
      if (sdk.DataModel.Segments.getAll().length > 0) break;
      await new Promise(r => setTimeout(r, 250));
    }
  });
}

export async function injectRapidHouseNumbers(page) {
  // Only bridge State.isReady() when running unauthenticated in Practice Mode (where wme-logged-in never fires).
  // When logged in via .env credentials, run 100% natively without any SDK wrapper!
  if (!hasWazeCredentials()) {
    await page.evaluate(() => {
      if (window.__rhnPracticeReadyBridged || typeof window.getWmeSdk !== "function") return;
      window.__rhnPracticeReadyBridged = true;
      const origGetWmeSdk = window.getWmeSdk.bind(window);
      window.getWmeSdk = opts => {
        const sdk = origGetWmeSdk(opts);
        if (opts?.scriptId !== "RHN_Script") return sdk;
        const isAsync = opts?.mode === "async";
        const stateProxy = new Proxy(sdk.State, {
          get(target, prop, receiver) {
            if (prop === "isReady") {
              return () => {
                const res = Reflect.get(target, prop, target).call(target);
                const syncState = origGetWmeSdk({ scriptId: "rhn_e2e_chk", scriptName: "RHN E2E Chk" }).State;
                const practiceReady = !syncState.isLoggedIn()
                  && syncState.isInitialized()
                  && syncState.isInitialMapDataLoaded();
                if (isAsync && typeof res?.then === "function") {
                  return res.then(val => Boolean(val || practiceReady));
                }
                return Boolean(res || practiceReady);
              };
            }
            const val = Reflect.get(target, prop, receiver);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
        return new Proxy(sdk, {
          get(target, prop, receiver) {
            if (prop === "State") return stateProxy;
            const val = Reflect.get(target, prop, receiver);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
      };
    });
  }

  const source = readScriptSource();
  await page.addScriptTag({ content: source });
  await page.waitForTimeout(300);
}

export async function pickCandidateSegmentIds(page, preferredId = 88313992) {
  return page.evaluate(async prefId => {
    const sdk = window.getWmeSdk({
      scriptId: "rhn_e2e_picker",
      scriptName: "RHN E2E Picker",
    });
    const userRank = sdk.State.getUserInfo?.()?.rank ?? 1;
    const segs = sdk.DataModel.Segments.getAll();
    const streetCounts = new Map();
    for (const s of segs) {
      if (s.primaryStreetId) {
        streetCounts.set(s.primaryStreetId, (streetCounts.get(s.primaryStreetId) || 0) + 1);
      }
    }

    const candidates = [];
    const isStreetEditable = s => !s.isDeleted
      && s.primaryStreetId
      && (s.roadType === 1 || s.roadType === 2 || s.roadType === 7)
      && (s.lockRank ?? 0) <= Math.max(1, userRank)
      && Array.isArray(s.geometry?.coordinates)
      && s.geometry.coordinates.length >= 2;

    const approxMeters = coords => {
      if (!Array.isArray(coords) || coords.length < 2) return 0;
      const cosLat = Math.cos((coords[0][1] * Math.PI) / 180);
      let total = 0;
      for (let i = 1; i < coords.length; i++) {
        const dx = (coords[i][0] - coords[i - 1][0]) * 111_320 * cosLat;
        const dy = (coords[i][1] - coords[i - 1][1]) * 110_540;
        total += Math.hypot(dx, dy);
      }
      return total;
    };

    const editable = segs
      .filter(isStreetEditable)
      .map(s => ({ s, len: approxMeters(s.geometry.coordinates) }))
      .sort((a, b) => b.len - a.len);

    // Prefer longer editable segments (avoiding short intersection stubs), single-segment streets first
    const pushCandidate = id => {
      const numId = Number(id);
      if (!candidates.includes(numId)) candidates.push(numId);
    };

    for (const { s, len } of editable) {
      if (len >= 60 && streetCounts.get(s.primaryStreetId) === 1) {
        pushCandidate(s.id);
      }
    }

    for (const { s, len } of editable) {
      if (len >= 60) {
        pushCandidate(s.id);
      }
    }

    const preferred = editable.find(({ s, len }) => Number(s.id) === prefId && len >= 40);
    if (preferred) {
      pushCandidate(preferred.s.id);
    }

    for (const { s } of editable) {
      pushCandidate(s.id);
    }

    if (!candidates.length) {
      for (const s of segs) {
        if (!s.isDeleted && Array.isArray(s.geometry?.coordinates) && s.geometry.coordinates.length >= 2) {
          candidates.push(Number(s.id));
        }
      }
    }
    if (!candidates.length) {
      throw new Error(`No segments loaded in WME viewport (count=${segs.length})`);
    }
    return candidates.slice(0, 8);
  }, preferredId);
}

export async function pickEditableSegmentId(page, preferredId = 88313992) {
  const ids = await pickCandidateSegmentIds(page, preferredId);
  return ids[0];
}

export async function ensureSegmentSelected(page, preferredId = 88313992) {
  const alreadyOpen = await page.locator("div#segment-edit-general").isVisible().catch(() => false);
  const candidates = await pickCandidateSegmentIds(page, preferredId);
  if (alreadyOpen) {
    const disabled = await page.locator("div#segment-edit-general wz-button:has(i.w-icon-home)")
      .evaluate(el => el.hasAttribute("disabled"))
      .catch(() => true);
    if (!disabled) {
      return candidates[0];
    }
  }

  for (const segId of candidates) {
    await page.evaluate(async id => {
      const sdk = window.getWmeSdk({
        scriptId: "rhn_e2e_selector",
        scriptName: "RHN E2E Selector",
      });
      const seg = sdk.DataModel.Segments.getById({ segmentId: id });
      if (seg?.geometry?.coordinates?.length) {
        const coords = seg.geometry.coordinates;
        let mid = coords[0];
        if (coords.length >= 2) {
          const cosLat = Math.cos((coords[0][1] * Math.PI) / 180);
          const segLens = [];
          let total = 0;
          for (let i = 1; i < coords.length; i++) {
            const dx = (coords[i][0] - coords[i - 1][0]) * 111_320 * cosLat;
            const dy = (coords[i][1] - coords[i - 1][1]) * 110_540;
            const d = Math.hypot(dx, dy);
            segLens.push(d);
            total += d;
          }
          const half = total / 2;
          let acc = 0;
          for (let i = 0; i < segLens.length; i++) {
            if (acc + segLens[i] >= half && segLens[i] > 0) {
              const t = (half - acc) / segLens[i];
              mid = [
                coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t,
                coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t,
              ];
              break;
            }
            acc += segLens[i];
          }
        }
        sdk.Map.setMapCenter({ lonLat: { lon: mid[0], lat: mid[1] }, zoomLevel: 18 });
      }
      sdk.Editing.setSelection({ selection: { ids: [id], objectType: "segment" } });
    }, segId);

    await page.locator("div#segment-edit-general").waitFor({ state: "visible", timeout: 15_000 });
    const addBtn = page.locator("div#segment-edit-general wz-button:has(i.w-icon-home)");
    await addBtn.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    const isDisabled = await addBtn.evaluate(el => el.hasAttribute("disabled")).catch(() => true);
    if (!isDisabled) {
      return segId;
    }
  }

  return candidates[0];
}

export async function getMapClickPointNearSegment(page, segmentId = 88313992, offset = { dx: 45, dy: 45 }) {
  const pt = await page.evaluate(({ id, dx, dy }) => {
    const mapEl = document.querySelector("#WazeMap");
    const rect = mapEl.getBoundingClientRect();
    const sdk = window.getWmeSdk({
      scriptId: "rhn_e2e_geom",
      scriptName: "RHN E2E Geom",
    });
    const seg = sdk.DataModel.Segments.getById({ segmentId: id });
    if (seg?.geometry?.coordinates?.length && sdk.Map?.getPixelFromLonLat) {
      const coords = seg.geometry.coordinates;
      let mid = coords[0];
      if (coords.length >= 2) {
        const cosLat = Math.cos((coords[0][1] * Math.PI) / 180);
        const segLens = [];
        let total = 0;
        for (let i = 1; i < coords.length; i++) {
          const dx = (coords[i][0] - coords[i - 1][0]) * 111_320 * cosLat;
          const dy = (coords[i][1] - coords[i - 1][1]) * 110_540;
          const d = Math.hypot(dx, dy);
          segLens.push(d);
          total += d;
        }
        const half = total / 2;
        let acc = 0;
        for (let i = 0; i < segLens.length; i++) {
          if (acc + segLens[i] >= half && segLens[i] > 0) {
            const t = (half - acc) / segLens[i];
            mid = [
              coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t,
              coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t,
            ];
            break;
          }
          acc += segLens[i];
        }
      }
      const px = sdk.Map.getPixelFromLonLat({ lonLat: { lon: mid[0], lat: mid[1] } });
      if (px && Number.isFinite(px.x) && Number.isFinite(px.y)) {
        // getPixelFromLonLat returns viewport coordinates when px is within mapRect, or map-relative
        const inMapViewport = px.x >= rect.left && px.x <= rect.right && px.y >= rect.top && px.y <= rect.bottom;
        return {
          x: (inMapViewport ? px.x : rect.left + px.x) + dx,
          y: (inMapViewport ? px.y : rect.top + px.y) + dy,
        };
      }
    }
    return {
      x: rect.left + rect.width / 2 + dx,
      y: rect.top + rect.height / 2 + dy,
    };
  }, { id: segmentId, dx: offset.dx, dy: offset.dy });

  return pt;
}

export async function clickMapToPlaceHouseNumber(page, segmentId, offset = { dx: 30, dy: 30 }) {
  const pt = await getMapClickPointNearSegment(page, segmentId, offset);
  const preview = page.locator(".house-numbers-layer .house-number .content.active.new");
  // Give WME (and v3.4.0's 100ms wme-selection-changed handler when 1 -> N street segments expand) time to settle
  await page.waitForTimeout(180);
  // Move pointer onto the map so WME enters hover-preview state (.content.active.new) before clicking
  for (let attempt = 0; attempt < 5; attempt++) {
    await page.mouse.move(pt.x + attempt, pt.y + attempt);
    if (await preview.isVisible().catch(() => false)) {
      break;
    }
    await page.waitForTimeout(120);
  }
  await page.mouse.click(pt.x, pt.y);
  return pt;
}

export async function cleanupHouseNumberMarkers(page) {
  const deleteButtons = page.locator(
    ".house-numbers-layer .house-number.is-active .delete-button, .house-numbers-layer .house-number .content.active .delete-button",
  );
  const count = await deleteButtons.count();
  for (let i = count - 1; i >= 0; i--) {
    await deleteButtons.nth(i).click({ force: true }).catch(() => {});
  }
}
