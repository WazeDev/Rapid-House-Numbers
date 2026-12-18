import { test, expect } from "@playwright/test";
import {
  cleanupHouseNumberMarkers,
  clickMapToPlaceHouseNumber,
  ensureSegmentSelected,
  enterPracticeModeAndWaitReady,
  injectRapidHouseNumbers,
  installUserscriptShims,
  pickEditableSegmentId,
  readScriptMetadata,
} from "./helpers/wmePage.mjs";

const { version: SCRIPT_VERSION } = readScriptMetadata();
let activeSegmentId = 88313992;

async function bootEditorWithRHN(page, { initialConfig = null, selectSegment = true } = {}) {
  await installUserscriptShims(page, { initialConfig });
  await enterPracticeModeAndWaitReady(page);
  await injectRapidHouseNumbers(page);
  if (selectSegment) {
    activeSegmentId = await ensureSegmentSelected(page, activeSegmentId);
    await expect(page.locator(".rapidHN-control")).toBeVisible({ timeout: 15_000 });
  }
}

test.describe("WME Rapid House Numbers (Live Practice Mode E2E)", () => {
  test("1. Live WME SDK capability probe (async mode, events, SpecialKeys, shortcuts)", async ({ page }) => {
    await installUserscriptShims(page);
    await enterPracticeModeAndWaitReady(page);
    const segId = await pickEditableSegmentId(page, activeSegmentId);

    const probeResults = await page.evaluate(async targetSegId => {
      const sdk = window.getWmeSdk({
        scriptId: "rhn_probe",
        scriptName: "RHN Probe",
        mode: "async",
      });

      const isReadyPromise = sdk.State.isReady();
      const isReadyPromiseLike = typeof isReadyPromise?.then === "function";
      const isReadyVal = await isReadyPromise;
      const isInitializedVal = await sdk.State.isInitialized();

      const viewportPromise = sdk.Map.getMapViewportElement();
      const viewportEl = await viewportPromise;

      const allShortcutsBefore = await sdk.Shortcuts.getAllShortcuts();

      const specialKeysSnapshot = {};
      for (const k of [33, 34, 35, 36, 45, 96, 97, 106, 107, 108, 109, 110, 111, 112, 123]) {
        specialKeysSnapshot[k] = window.W?.accelerators?.SpecialKeys?.[k] ?? null;
      }

      const featureEditorEvents = [];
      sdk.Events.on({
        eventName: "wme-feature-editor-opened",
        eventHandler: evt => {
          const btn = document.querySelector("div#segment-edit-general > div wz-button i.w-icon-home");
          featureEditorEvents.push({
            payload: evt ?? null,
            hasHomeButtonSync: Boolean(btn),
          });
        },
      });

      const markerAddedEvents = [];
      sdk.Events.on({
        eventName: "wme-map-house-number-marker-added",
        eventHandler: evt => {
          const check = () => document.querySelector(".house-numbers-layer .house-number .content.active:not(.new) input.number");
          const entry = {
            payload: evt ?? null,
            hasActiveInputSync: Boolean(check()),
            hasActiveInputRaf1: false,
            hasActiveInputRaf2: false,
            hasActiveInput50ms: false,
          };
          markerAddedEvents.push(entry);
          requestAnimationFrame(() => {
            entry.hasActiveInputRaf1 = Boolean(check());
            requestAnimationFrame(() => {
              entry.hasActiveInputRaf2 = Boolean(check());
            });
          });
          setTimeout(() => {
            entry.hasActiveInput50ms = Boolean(check());
          }, 50);
        },
      });

      window.__rhnProbe = {
        sdk,
        featureEditorEvents,
        markerAddedEvents,
      };

      const selection = await sdk.Editing.getSelection();
      if (!selection || selection.objectType !== "segment") {
        const seg = await sdk.DataModel.Segments.getById({ segmentId: targetSegId });
        if (seg?.geometry?.coordinates?.length) {
          const coords = seg.geometry.coordinates;
          const mid = coords[Math.floor(coords.length / 2)];
          await sdk.Map.setMapCenter({ lonLat: { lon: mid[0], lat: mid[1] }, zoomLevel: 18 });
        }
        await sdk.Editing.setSelection({ selection: { ids: [targetSegId], objectType: "segment" } });
      }

      // Test whether creating a shortcut and reading getAllShortcuts works in async mode
      const apInUse = await sdk.Shortcuts.areShortcutKeysInUse({ shortcutKeys: "A+p" });
      await sdk.Shortcuts.createShortcut({
        shortcutId: "rhn_probe_shortcut",
        description: "RHN Probe Shortcut",
        shortcutKeys: "C+A+S+k",
        callback: () => {},
      });
      const inUse = await sdk.Shortcuts.areShortcutKeysInUse({ shortcutKeys: "C+A+S+k" });
      const allShortcutsAfter = await sdk.Shortcuts.getAllShortcuts();
      const created = allShortcutsAfter.find(s => s.shortcutId === "rhn_probe_shortcut");
      await sdk.Shortcuts.deleteShortcut({ shortcutId: "rhn_probe_shortcut" });

      const zoomLevel = await sdk.Map.getZoomLevel();

      return {
        targetSegId,
        zoomLevel,
        isReadyPromiseLike,
        isReadyVal,
        isInitializedVal,
        hasViewportEl: Boolean(viewportEl && typeof viewportEl.addEventListener === "function"),
        viewportInfo: viewportEl ? {
          id: viewportEl.id,
          tag: viewportEl.tagName,
          tabIndex: viewportEl.tabIndex,
          wazeMapTabIndex: document.querySelector("#WazeMap")?.tabIndex ?? null,
          wazeMapContainsViewport: document.querySelector("#WazeMap")?.contains(viewportEl) ?? false,
        } : null,
        shortcutCountBefore: allShortcutsBefore.length,
        apInUse,
        inUseAfterCreate: inUse,
        createdShortcut: created ? { shortcutId: created.shortcutId, shortcutKeys: created.shortcutKeys } : null,
        specialKeysSnapshot,
      };
    }, segId);

    expect(probeResults.isReadyPromiseLike).toBe(true);
    expect(probeResults.isInitializedVal).toBe(true);
    expect(probeResults.hasViewportEl).toBe(true);
    expect(probeResults.inUseAfterCreate).toBe(true);
    expect(probeResults.createdShortcut?.shortcutId).toBe("rhn_probe_shortcut");

    // Ensure segment editor is open, then click Add HN & drop a marker to inspect wme-map-house-number-marker-added
    await ensureSegmentSelected(page, segId);
    const addHnBtn = page.locator("div#segment-edit-general wz-button:has(i.w-icon-home)");
    await expect(addHnBtn).toBeVisible();
    await addHnBtn.click();
    await page.waitForTimeout(300);
    await clickMapToPlaceHouseNumber(page, segId, { dx: 30, dy: 30 });
    await expect(page.locator(".house-numbers-layer .house-number .content.active:not(.new) input.number")).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(100);

    const eventProbe = await page.evaluate(async () => {
      const sdk = window.__rhnProbe.sdk;
      // Probe async getSelection & Events.off & shortcut rendering without W.accelerators overrides
      const selection = await sdk.Editing.getSelection();

      let offWorked = true;
      const tmpHandler = () => {};
      sdk.Events.on({ eventName: "wme-map-house-number-marker-added", eventHandler: tmpHandler });
      try {
        sdk.Events.off({ eventName: "wme-map-house-number-marker-added", eventHandler: tmpHandler });
      } catch (e) {
        offWorked = String(e);
      }

      // Register comma, period, numpad +, empty string shortcuts to inspect live WME rendering
      const testDefs = [
        { shortcutId: "rhn_p_comma", description: "Probe Comma", shortcutKeys: "188", callback: () => {} },
        { shortcutId: "rhn_p_dot", description: "Probe Dot", shortcutKeys: "190", callback: () => {} },
        { shortcutId: "rhn_p_numplus", description: "Probe NumPlus", shortcutKeys: "107", callback: () => {} },
        { shortcutId: "rhn_p_empty", description: "Probe Empty", shortcutKeys: null, callback: () => {} },
      ];
      for (const s of testDefs) {
        await sdk.Shortcuts.createShortcut(s);
      }

      return {
        selection,
        offWorked,
        featureEditorEvents: window.__rhnProbe.featureEditorEvents,
        markerAddedEvents: window.__rhnProbe.markerAddedEvents,
      };
    });

    // Open keyboard shortcuts dialog to inspect how WME natively renders 188, 190, 107, null
    await page.locator("#keyboard-dialog-link").click();
    const probeSection = page.locator("section.shortcut-action-group", { hasText: "RHN Probe" });
    await expect(probeSection).toBeVisible({ timeout: 10_000 });
    const nativeKbdRender = await probeSection.locator("p.shortcut-action").evaluateAll(els =>
      els.map(el => ({
        name: el.querySelector(".shortcut-action-name")?.textContent?.trim(),
        kbd: [...el.querySelectorAll("kbd")].map(k => k.textContent?.trim()),
      })),
    );
    await page.keyboard.press("Escape");

    await page.evaluate(async () => {
      const sdk = window.__rhnProbe.sdk;
      for (const id of ["rhn_p_comma", "rhn_p_dot", "rhn_p_numplus", "rhn_p_empty"]) {
        await sdk.Shortcuts.deleteShortcut({ shortcutId: id });
      }
    });

    expect(eventProbe.offWorked).toBe(true);
    expect(eventProbe.selection?.objectType).toBe("segment");
    expect(eventProbe.markerAddedEvents.length).toBeGreaterThan(0);
    expect(nativeKbdRender.find(r => r.name === "Probe NumPlus")?.kbd).toEqual(["+"]);
    await cleanupHouseNumberMarkers(page);
  });

  test("2. Segment selection, RHN control injection, Show More toggle, and non-segment guard", async ({ page }) => {
    await bootEditorWithRHN(page, {
      initialConfig: { value: "1", increment: 2, version: SCRIPT_VERSION, settingsVisible: false },
    });

    await expect(page.locator(".rapidHN-control")).toHaveCount(1);
    await expect(page.locator("wz-button:has(i.w-icon-home)")).toContainText("HN");
    await expect(page.locator("wz-button.swapSpecialButton")).toBeVisible();
    await expect(page.locator(".rapidHN-settings").first()).toBeHidden();

    // Expand Show More and check persistence
    await page.locator("wz-button.toggleRHNSettings").click();
    await expect(page.locator(".rapidHN-settings").first()).toBeVisible();
    await expect(page.locator("wz-button.toggleRHNSettings")).toContainText("Hide More");

    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("rapidHN")));
    expect(stored.settingsVisible).toBe(true);

    // Collapse again
    await page.locator("wz-button.toggleRHNSettings").click();
    await expect(page.locator(".rapidHN-settings").first()).toBeHidden();

    // Clear selection and re-select segment -> controls should not duplicate
    await page.evaluate(async segId => {
      const sdk = window.getWmeSdk({ scriptId: "rhn_e2e_sel", scriptName: "RHN E2E Sel" });
      sdk.Editing.clearSelection?.();
      await new Promise(r => setTimeout(r, 150));
      sdk.Editing.setSelection({ selection: { ids: [segId], objectType: "segment" } });
    }, activeSegmentId);

    await expect(page.locator(".rapidHN-control")).toHaveCount(1);
  });

  test("3. Live house number placement, sequence injection, non-empty guard, and disable/enable", async ({ page }) => {
    await bootEditorWithRHN(page, {
      initialConfig: { value: "9010", increment: 2, version: SCRIPT_VERSION },
    });

    const hnInputs = page.locator(".house-numbers-layer .house-number .content:not(.new) input.number");

    // Place first HN via Add HN button -> RHN injects "9010"
    await page.locator("wz-button:has(i.w-icon-home)").click();
    await page.waitForTimeout(250);
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: 30, dy: 30 });

    await expect.poll(
      () => hnInputs.evaluateAll(els => els.map(e => e.value)),
      { timeout: 10_000 },
    ).toContain("9010");
    await expect(page.locator("input.rapidHN.next")).toHaveValue("9012");

    // Disable RHN by setting increment = 0 -> new marker stays active and empty
    const incInput = page.locator("input.rapidHN.increment");
    await incInput.fill("0");
    await incInput.dispatchEvent("change");

    await page.locator("wz-button:has(i.w-icon-home)").click();
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: -30, dy: 30 });

    const activeInput = page.locator(".house-numbers-layer .house-number .content.active:not(.new) input.number");
    await expect(activeInput).toBeVisible({ timeout: 10_000 });
    await expect(activeInput).toHaveValue("");
    await expect(page.locator("input.rapidHN.next")).toHaveValue("9012");

    // Re-enable with increment = 2 and place another HN
    await cleanupHouseNumberMarkers(page);
    await incInput.fill("2");
    await incInput.dispatchEvent("change");

    await page.locator("wz-button:has(i.w-icon-home)").click();
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: 40, dy: -30 });

    await expect.poll(
      () => hnInputs.evaluateAll(els => els.map(e => e.value)),
      { timeout: 10_000 },
    ).toEqual(expect.arrayContaining(["9010", "9012"]));
    await expect(page.locator("input.rapidHN.next")).toHaveValue("9014");

    await cleanupHouseNumberMarkers(page);
  });

  test("4. Live map keydown accelerators: H, 1-9 one-time increment, Numpad, input guard", async ({ page }) => {
    await bootEditorWithRHN(page, {
      initialConfig: { value: "9101", increment: 2, version: SCRIPT_VERSION },
    });

    const hnInputs = page.locator(".house-numbers-layer .house-number .content:not(.new) input.number");
    const mapViewport = page.locator("#WazeMap");

    // Focus map viewport and press 'h' -> places next=9101, advances to 9103
    await expect(page.locator("input.rapidHN.next")).toHaveValue("9101");
    await mapViewport.focus();
    await page.keyboard.press("KeyH");
    await page.waitForTimeout(250);
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: 30, dy: 30 });

    await expect.poll(
      () => hnInputs.evaluateAll(els => els.map(e => e.value)),
      { timeout: 10_000 },
    ).toContain("9101");
    await expect(page.locator("input.rapidHN.next")).toHaveValue("9103");

    // Press '4' on map viewport -> one-time increment +4 -> places 9103, advances to 9107
    await mapViewport.focus();
    await page.keyboard.press("Digit4");
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: -35, dy: -30 });

    await expect.poll(
      () => hnInputs.evaluateAll(els => els.map(e => e.value)),
      { timeout: 10_000 },
    ).toContain("9103");
    await expect(page.locator("input.rapidHN.next")).toHaveValue("9107");

    // Press Numpad 5 (keyCode 101, matching NumLock-on Numpad5) -> one-time increment +5 -> places 9107, advances to 9112
    await mapViewport.focus();
    await page.evaluate(() => {
      document.querySelector("#WazeMap").dispatchEvent(
        new KeyboardEvent("keydown", { key: "5", code: "Numpad5", keyCode: 101, which: 101, bubbles: true, cancelable: true }),
      );
    });
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: 45, dy: -20 });

    await expect.poll(
      () => hnInputs.evaluateAll(els => els.map(e => e.value)),
      { timeout: 10_000 },
    ).toContain("9107");
    await expect(page.locator("input.rapidHN.next")).toHaveValue("9112");

    // Press 'h' again -> reverts to configured increment +2 -> places 9112, advances to 9114
    await mapViewport.focus();
    await page.keyboard.press("KeyH");
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: -45, dy: 25 });

    await expect.poll(
      () => hnInputs.evaluateAll(els => els.map(e => e.value)),
      { timeout: 10_000 },
    ).toContain("9112");
    await expect(page.locator("input.rapidHN.next")).toHaveValue("9114");

    const placedValues = await hnInputs.evaluateAll(els => els.map(el => el.value));
    expect(placedValues).toEqual(expect.arrayContaining(["9101", "9103", "9107", "9112"]));

    // Pressing 'h' while focused inside Next input must NOT trigger Add HN placement mode
    const nextInput = page.locator("input.rapidHN.next");
    await nextInput.focus();
    await page.keyboard.press("KeyH");
    await expect(nextInput).toHaveValue("9114h");

    await cleanupHouseNumberMarkers(page);
  });

  test("5. Subnumber Mode, Block Jump, Quick buttons, Reset, and reload persistence", async ({ page }) => {
    await bootEditorWithRHN(page, {
      initialConfig: {
        value: "7",
        increment: 2,
        special: "/1",
        specialIncrement: 1,
        blockSize: 100,
        settingsVisible: true,
        version: SCRIPT_VERSION,
      },
    });

    // Subnumber Mode ON -> 7/1, inc 1
    await page.locator("wz-button.swapSpecialButton").click();
    await expect(page.locator("input.rapidHN.next")).toHaveValue("7/1");
    await expect(page.locator("input.rapidHN.increment")).toHaveValue("1");
    await expect(page.locator("wz-button.swapSpecialButton")).toContainText("Normal Mode");

    // Edit Next in Subnumber Mode -> updates stashed base
    const nextInput = page.locator("input.rapidHN.next");
    await nextInput.fill("2656/3");
    await nextInput.dispatchEvent("change");

    // Block jump in Subnumber Mode -> 2700/1
    await expect(page.locator("wz-button.blockRHN")).toHaveAttribute("title", "Jump to 2700");
    await page.locator("wz-button.blockRHN").click();
    await expect(nextInput).toHaveValue("2700/1");

    // Exit Subnumber Mode -> 2700, inc 2
    await page.locator("wz-button.swapSpecialButton").click();
    await expect(nextInput).toHaveValue("2700");
    await expect(page.locator("input.rapidHN.increment")).toHaveValue("2");

    // +2, +1, -1 quick buttons
    await page.locator("wz-button.up2RHN").click();
    await expect(nextInput).toHaveValue("2702");
    await page.locator("wz-button.up1RHN").click();
    await expect(nextInput).toHaveValue("2703");
    await page.locator("wz-button.down1RHN").click();
    await expect(nextInput).toHaveValue("2702");

    // Next block on odd vs even: 2702 -> 2800
    await page.locator("wz-button.blockRHN").click();
    await expect(nextInput).toHaveValue("2800");

    // Reset to 1 -> Reset to 2
    await page.locator("wz-button.resetRHN").click();
    await expect(nextInput).toHaveValue("1");
    await page.locator("wz-button.resetRHN").click();
    await expect(nextInput).toHaveValue("2");

    // Reload page and confirm persistence
    await page.reload({ waitUntil: "domcontentloaded" });
    await enterPracticeModeAndWaitReady(page, null);
    await injectRapidHouseNumbers(page);
    await ensureSegmentSelected(page, activeSegmentId);
    await expect(page.locator("input.rapidHN.next")).toHaveValue("2");
    await expect(page.locator(".rapidHN-settings").first()).toBeVisible();
  });

  test("6. Live WME keyboard shortcuts dialog & shortcut actions", async ({ page }) => {
    await bootEditorWithRHN(page, {
      initialConfig: { value: "5", increment: 2, version: SCRIPT_VERSION, settingsVisible: true },
    });

    // Open WME keyboard shortcuts dialog
    await page.locator("#keyboard-dialog-link").click();
    const rhnGroup = page.locator("section.shortcut-action-group", {
      hasText: "WME Rapid House Numbers",
    });
    await expect(rhnGroup).toBeVisible({ timeout: 10_000 });
    await expect(rhnGroup.locator("p.shortcut-action")).toHaveCount(9);
    await expect(rhnGroup.locator("kbd", { hasText: "," })).toBeVisible({ timeout: 5_000 });
    await expect(rhnGroup.locator("kbd", { hasText: "." })).toBeVisible({ timeout: 5_000 });

    // Read shortcut key representations as rendered by WME
    const renderedShortcuts = await rhnGroup.locator("p.shortcut-action").evaluateAll(els =>
      els.map(el => ({
        name: el.querySelector(".shortcut-action-name")?.textContent?.trim(),
        kbd: el.querySelector("kbd")?.textContent?.trim() ?? null,
      })),
    );

    // Verify ¼ and ¾ were normalized to , and . in the shortcuts dialog
    const commaShortcut = renderedShortcuts.find(s => s.name === "Increment HN (default, do not change)");
    const dotShortcut = renderedShortcuts.find(s => s.name === "Decrement HN (default, do not change)");
    expect(commaShortcut?.kbd).toBe(",");
    expect(dotShortcut?.kbd).toBe(".");

    // Close dialog via close button (Escape in WME also clears segment selection)
    const closeDialogBtn = page.locator("#wz-dialog-container button[aria-label='Close'], #wz-dialog-container .close-button, wz-dialog .close-button, button[aria-label='Close']").first();
    if (await closeDialogBtn.isVisible().catch(() => false)) {
      await closeDialogBtn.click();
    } else {
      await page.keyboard.press("Escape");
      await ensureSegmentSelected(page, activeSegmentId);
    }

    // Exercise live WME-registered shortcuts on the map
    await page.locator("#WazeMap").focus();
    await page.keyboard.press("Comma"); // +1
    await expect(page.locator("input.rapidHN.next")).toHaveValue("6");

    await page.keyboard.press("Period"); // -1
    await expect(page.locator("input.rapidHN.next")).toHaveValue("5");

    await page.keyboard.press("NumpadMultiply"); // invert increment -> -2
    await expect(page.locator("input.rapidHN.increment")).toHaveValue("-2");

    await page.keyboard.press("NumpadDivide"); // next block from 5 (odd, blockSize 100) -> 101
    await expect(page.locator("input.rapidHN.next")).toHaveValue("101");

    await page.keyboard.press("KeyV"); // Reset to 1
    await expect(page.locator("input.rapidHN.next")).toHaveValue("1");
  });

  test("7. Changelog modal triggers once on version upgrade", async ({ page }) => {
    await bootEditorWithRHN(page, {
      initialConfig: { value: "1", increment: 2, version: "3.3.1" },
    });

    const calls = await page.evaluate(() => window.__rhnUpdateCalls);
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toBe("WME Rapid House Numbers");
    expect(calls[0][1]).toBe(`V3.3.1 -> V${SCRIPT_VERSION}`);

    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("rapidHN")));
    expect(stored.version).toBe(SCRIPT_VERSION);
  });

  test("8. Alphabetic and compound house number sequences on live map", async ({ page }) => {
    await bootEditorWithRHN(page, {
      initialConfig: { value: "97A", increment: 1, version: SCRIPT_VERSION },
    });

    const hnInputs = page.locator(".house-numbers-layer .house-number .content:not(.new) input.number");
    const nextInput = page.locator("input.rapidHN.next");

    await page.locator("wz-button:has(i.w-icon-home)").click();
    await page.waitForTimeout(250);
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: 30, dy: 30 });
    await expect.poll(
      () => hnInputs.evaluateAll(els => els.map(e => e.value)),
      { timeout: 10_000 },
    ).toContain("97A");
    await expect(nextInput).toHaveValue("97B");

    await nextInput.fill("910-1");
    await nextInput.dispatchEvent("change");
    await page.locator("wz-button:has(i.w-icon-home)").click();
    await clickMapToPlaceHouseNumber(page, activeSegmentId, { dx: -30, dy: 30 });
    await expect.poll(
      () => hnInputs.evaluateAll(els => els.map(e => e.value)),
      { timeout: 10_000 },
    ).toEqual(expect.arrayContaining(["97A", "910-1"]));
    await expect(nextInput).toHaveValue("910-2");

    const values = await hnInputs.evaluateAll(els => els.map(el => el.value));
    expect(values).toEqual(expect.arrayContaining(["910-1", "97A"]));

    await cleanupHouseNumberMarkers(page);
  });
});
