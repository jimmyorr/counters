/* ==========================================================================
   COUNTERS MODERN JAVASCRIPT CONTROLLER
   Vanilla ES6+ implementation with dynamic state management, local storage,
   Web Audio synthesizer, and custom mathematical overlays.
   ========================================================================== */

import { Preferences } from "@capacitor/preferences";
import { KeepAwake } from "@capacitor-community/keep-awake";
import { registerSW } from "virtual:pwa-register";
import {
  Haptics,
  ImpactStyle,
  NotificationType,
} from "@capacitor/haptics";
import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { StatusBar, Style as StatusBarStyle } from "@capacitor/status-bar";
import { Keyboard } from "@capacitor/keyboard";
import confetti from "canvas-confetti";
import { FirebaseAnalytics } from "@capacitor-firebase/analytics";
import { log } from "./logger.js";
import { getSessionSeason } from "./seasons.js";
import {
  PALETTES,
  PALETTE_INSTRUMENTS as SHIPPED_PALETTE_INSTRUMENTS,
  COUNTER_PLACEHOLDER_LABELS,
  hueOf,
  sortColorsByHue,
  hslToHex,
  getReadableTextColor,
  hexToHsl,
  getHeaderTextColor,
  getReadableInk,
  getInkOnLightTint,
  getInkOnDarkTint,
  applyAccentTokens as applySharedAccentTokens,
} from "./palettes.js";

(function () {
  "use strict";

  const isLabMode =
    new URLSearchParams(window.location.search).get("lab") === "1";

  // Google Analytics Sidecar (Web only)
  if (!Capacitor.isNativePlatform()) {
    const gtagScript = document.createElement("script");
    gtagScript.async = true;
    gtagScript.src = "https://www.googletagmanager.com/gtag/js?id=G-K0MFHHQ1RM";
    document.head.appendChild(gtagScript);

    window.dataLayer = window.dataLayer || [];
    function gtag() {
      window.dataLayer.push(arguments);
    }
    window.gtag = gtag;
    gtag("js", new Date());
    gtag("config", "G-K0MFHHQ1RM");
  } else {
    // Native App via Capacitor
    FirebaseAnalytics.setEnabled({ enabled: true }).catch((err) => {
      log.error("Failed to enable Firebase Analytics:", err);
    });
    const appStoreContainer = document.getElementById("about-app-store-container");
    if (appStoreContainer) {
      appStoreContainer.style.display = "none";
    }
  }

  // Whether the user asked the OS to minimize non-essential motion
  const prefersReducedMotion = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Freeze the background shell (.ambient-backdrop, .app-main, .app-nav) at its
  // pre-dialog pixel dimensions while any modal sheet or software keyboard is
  // active. On native iOS/Android ("resize": "native"), opening the keyboard
  // shrinks the WebView height (and drops safe-area-inset-bottom to 0), which
  // would otherwise smoosh flex-stretched counter cards upward behind the
  // blurred dialog backdrop.
  let lockedViewportWidth = 0;
  let lockedWindowHeight = 0;
  let unlockViewportTimer = null;

  const snapshotBackgroundViewport = () => {
    const root = document.documentElement;
    const appMain = document.querySelector(".app-main");
    const appNav = document.querySelector(".app-nav");
    if (!appMain || !appNav) return;
    lockedViewportWidth = window.innerWidth;
    lockedWindowHeight = window.innerHeight;
    root.style.setProperty("--locked-app-height", `${window.innerHeight}px`);
    root.style.setProperty("--locked-main-height", `${appMain.offsetHeight}px`);
    root.style.setProperty("--locked-nav-top", `${appNav.offsetTop}px`);
    root.style.setProperty("--locked-nav-height", `${appNav.offsetHeight}px`);
  };

  const lockBackgroundViewport = () => {
    if (unlockViewportTimer) {
      clearTimeout(unlockViewportTimer);
      unlockViewportTimer = null;
    }
    const root = document.documentElement;
    if (!root.classList.contains("viewport-locked")) {
      snapshotBackgroundViewport();
      root.classList.add("viewport-locked");
    }
  };

  const unlockBackgroundViewportNow = () => {
    if (unlockViewportTimer) {
      clearTimeout(unlockViewportTimer);
      unlockViewportTimer = null;
    }
    const root = document.documentElement;
    root.classList.remove("viewport-locked");
    root.style.removeProperty("--locked-app-height");
    root.style.removeProperty("--locked-main-height");
    root.style.removeProperty("--locked-nav-top");
    root.style.removeProperty("--locked-nav-height");
  };

  const tryReleaseBackgroundViewport = () => {
    const root = document.documentElement;
    if (!root.classList.contains("viewport-locked")) return;
    // Stay locked while any dialog is open (including WebKit's .closing exit)
    if (document.querySelector("dialog[open]")) return;
    const typing = document.activeElement?.matches("input, textarea") ?? false;
    if (typing) return;

    const vv = window.visualViewport;
    const heightRestored =
      window.innerHeight >= lockedWindowHeight - 2 &&
      (!vv || Math.abs(vv.height - lockedWindowHeight) <= 2);

    if (heightRestored) {
      unlockBackgroundViewportNow();
      return;
    }

    // Native keyboard is still animating closed; wait for the WebView to finish
    // expanding back to lockedWindowHeight, with a fallback if the window was
    // genuinely resized smaller.
    if (!unlockViewportTimer) {
      unlockViewportTimer = setTimeout(() => {
        unlockViewportTimer = null;
        if (!document.querySelector("dialog[open]")) {
          unlockBackgroundViewportNow();
        }
      }, 500);
    }
  };

  // Track the software keyboard so bottom sheets sit cleanly above it and the
  // edit sheet fills the space above it (issue #37). Sets .keyboard-open on
  // <html> plus --vv-height (visible height) and --vv-bottom (how far the
  // visible area's bottom sits above the layout viewport's). Each platform
  // shows the keyboard differently:
  //  - Native apps: the Keyboard plugin shrinks the whole web view, so the
  //    window itself gets shorter and --vv-bottom stays 0.
  //  - Mobile web (iOS Safari & Android Chrome): only the visual viewport
  //    shrinks (and may scroll), so the sheet is lifted by --vv-bottom.
  // Best effort on the web; desktop never matches (no coarse pointer).
  let fullViewportHeight = 0;
  let lastKeyboardVisibleHeight = 0;
  let viewportWidth = 0;
  const syncKeyboardState = () => {
    const vv = window.visualViewport;
    if (!vv) return;
    if (
      document.querySelector("dialog[open]") &&
      (window.scrollY !== 0 || window.scrollX !== 0)
    ) {
      window.scrollTo(0, 0);
    }
    // Rotation or a window resize starts a new baseline
    if (window.innerWidth !== viewportWidth) {
      viewportWidth = window.innerWidth;
      fullViewportHeight = 0;
    }
    fullViewportHeight = Math.max(fullViewportHeight, window.innerHeight);
    const typing = document.activeElement?.matches("input, textarea") ?? false;
    const keyboardOpen =
      typing &&
      window.matchMedia("(pointer: coarse)").matches &&
      fullViewportHeight - vv.height > 150;
    const root = document.documentElement;
    root.classList.toggle("keyboard-open", keyboardOpen);
    if (keyboardOpen) {
      root.style.setProperty("--vv-height", `${vv.height}px`);
      root.style.setProperty(
        "--vv-bottom",
        `${Math.max(0, window.innerHeight - vv.offsetTop - vv.height)}px`,
      );
    } else {
      root.style.removeProperty("--vv-height");
      root.style.removeProperty("--vv-bottom");
    }

    // The sheet shrinks to the space above the keyboard after the field was
    // focused, so a field low in a scrolling sheet (Settings' quick-add
    // values) ends up under the keyboard. Bring it back into view once the
    // new size has applied, and again whenever the visible height changes.
    if (keyboardOpen && vv.height !== lastKeyboardVisibleHeight) {
      const field = document.activeElement;
      if (field?.closest("dialog[open]")) {
        requestAnimationFrame(() => {
          if (document.activeElement === field) {
            field.scrollIntoView({ block: "center" });
            if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
          }
        });
      }
    }
    lastKeyboardVisibleHeight = keyboardOpen ? vv.height : 0;

    if (
      root.classList.contains("viewport-locked") &&
      window.innerWidth !== lockedViewportWidth &&
      !keyboardOpen
    ) {
      root.classList.remove("viewport-locked");
      snapshotBackgroundViewport();
      if (document.querySelector("dialog[open]")) {
        root.classList.add("viewport-locked");
      } else {
        unlockBackgroundViewportNow();
      }
    } else if (root.classList.contains("viewport-locked")) {
      tryReleaseBackgroundViewport();
    }
  };

  window.visualViewport?.addEventListener("resize", syncKeyboardState);
  window.visualViewport?.addEventListener("scroll", syncKeyboardState);
  window.addEventListener("resize", syncKeyboardState);
  // The keyboard can close without a resize reaching us first (e.g. blur)
  document.addEventListener("focusin", (e) => {
    if (
      e.target instanceof Element &&
      e.target.matches("input, textarea") &&
      window.matchMedia("(pointer: coarse)").matches
    ) {
      lockBackgroundViewport();
    }
    syncKeyboardState();
  });
  document.addEventListener("focusout", () => setTimeout(syncKeyboardState, 0));
  if (Capacitor.getPlatform() === "ios") {
    // The prev/next/done bar costs 44pt above the keyboard; the sheet's Save
    // button and Enter cover what it offers
    Keyboard.setAccessoryBarVisible({ isVisible: false }).catch((err) => {
      log.warn("Failed to hide keyboard accessory bar:", err);
    });
  }

  // Central helper to track when dialogs are opened.
  // This is used to prevent synthetic 'click' events from instantly closing them.
  // openSeq orders stacked dialogs so Back closes the topmost one.
  let dialogOpenSeq = 0;
  const openDialog = (dialog) => {
    // Reopened while still playing its exit (below): finish closing first
    if (dialog.closeTimer) {
      clearTimeout(dialog.closeTimer);
      dialog.closeTimer = null;
      HTMLDialogElement.prototype.close.call(dialog);
      dialog.classList.remove("closing");
    }
    lockBackgroundViewport();
    dialog.style.transform = "";
    dialog.dataset.openedAt = Date.now().toString();
    dialog.dataset.openSeq = String(++dialogOpenSeq);
    dialog.showModal();
  };

  // Where the CSS overlay property isn't supported (WebKit, so Safari and the
  // iOS app), a dialog leaves the top layer the moment it closes, taking its
  // backdrop with it, so its exit transition never plays. There each dialog's
  // close() adds .closing, which plays the exit (index.css), and closes for
  // real once it's done. Escape goes the same way. Chrome plays it on its own.
  if (!CSS.supports("overlay", "auto")) {
    const nativeClose = HTMLDialogElement.prototype.close;
    document.querySelectorAll("dialog").forEach((dialog) => {
      dialog.close = (returnValue) => {
        if (!dialog.open || dialog.closeTimer) return;
        dialog.classList.add("closing");
        // The .closing transitions' length in index.css: quicker than the
        // usual exit, as the page behind ignores taps until the dialog closes
        const exitMs = prefersReducedMotion() ? 150 : 250;
        dialog.closeTimer = setTimeout(() => {
          dialog.closeTimer = null;
          nativeClose.call(dialog, returnValue);
          dialog.classList.remove("closing");
          tryReleaseBackgroundViewport();
        }, exitMs);
      };
      dialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        dialog.close();
      });
    });
  }

  // ------------------------------------------------------------------------
  // 1. Core Reactive State System
  // ------------------------------------------------------------------------
  const state = {
    counters: [],
    settings: {
      layout: "list",
      topBarContent: "highest",
      autoSort: false,
      soundEnabled: true,
      hapticsEnabled: true,
      quickAddValues: [5, 10, 15, 20, 50, 100],
      themeHue: 205,
      keepAwake: false,
      palette: "bold",
      diceMode: "exact",
    },
    history: [],
    historicCounters: [],
    currentTab: "counters",

    // Active actions/focus states
    activeCounterIdForCalc: null,
    activeCounterIdForEdit: null,
    calcPendingOperation: "plus", // 'plus' or 'minus'
    calcNumpadValue: "",
    calcQuickSign: "plus", // sign of the quick-add presets: 'plus' or 'minus'
    calcOpenedByKeyboard: false,
    autoSortTimeout: null,
  };

  // Shipped palettes live in palettes.js; lab mode may register a temporary candidate
  const palettes = { ...PALETTES };
  let activeLabCandidateKey = null;

  const getSwatchesInDisplayOrder = () =>
    [...getSwatches()].sort((a, b) => hueOf(a.hex) - hueOf(b.hex));

  // Swatches ({ id, class, hex, name }) for the active palette
  const getSwatches = () => {
    const active = palettes[state.settings.palette] || palettes.bold;
    return active.colors.map((hex, id) => ({
      id,
      class: `card-color-${id}`,
      hex,
      name: active.names?.[id] || `Color ${id + 1}`,
    }));
  };

  // Helper: Mix a #rrggbb color toward another by t (0-1)
  const mixHex = (hex, toward, t) =>
    "#" +
    [1, 3, 5]
      .map((i) => {
        const from = parseInt(hex.slice(i, i + 2), 16);
        const to = parseInt(toward.slice(i, i + 2), 16);
        return Math.round(from + (to - from) * t).toString(16).padStart(2, "0");
      })
      .join("");

  // Dice catalog mapped 1:1 to the 8 slots of the active palette
  const DICE_CATALOG = [
    { sides: 2, label: "d2", name: "Coin (d2)" },
    { sides: 4, label: "d4", name: "d4" },
    { sides: 6, label: "d6", name: "d6" },
    { sides: 8, label: "d8", name: "d8" },
    { sides: 10, label: "d10", name: "d10" },
    { sides: 12, label: "d12", name: "d12" },
    { sides: 20, label: "d20", name: "d20" },
    { sides: 100, label: "d100", name: "d100" },
  ];

  // Sync minimalist flat SVG die color tokens on #tab-dice from the active palette
  const applyDicePalette = () => {
    const tabDice = $("#tab-dice");
    if (!tabDice) return;
    const swatches = getSwatches();
    DICE_CATALOG.forEach((die, idx) => {
      const hex = swatches[idx % swatches.length]?.hex || "#38bdf8";
      const ink = getReadableTextColor(hex);
      const edge = mixHex(hex, "#000000", 0.18);
      tabDice.style.setProperty(`--die-c-${die.sides}`, hex);
      tabDice.style.setProperty(`--die-c-${die.sides}-ink`, ink);
      tabDice.style.setProperty(`--die-c-${die.sides}-edge`, edge);
    });
  };
  const hexToRgba = (hex, alpha) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };

  let ambientInitialized = false;
  let currentAmbientLeaderHex = null;

  // Subtle ambient radial gradient influenced by the current leader (or calm
  // theme-hue fallback when empty or showing Total). Transitions slowly via
  // CSS @property once initialized.
  const updateAmbientBackdrop = (
    leaderHex = null,
    { immediate = false } = {},
  ) => {
    currentAmbientLeaderHex = leaderHex;
    const backdrop = document.getElementById("ambient-backdrop");
    if (!backdrop) return;

    const isDark = document.documentElement.classList.contains("dark-mode");
    let glow1, glow2, glow3;

    if (leaderHex && /^#[0-9a-f]{6}$/i.test(leaderHex)) {
      const { h, s, l } = hexToHsl(leaderHex);
      if (s < 10) {
        // Near-neutral custom colors (#ffffff, #000000, greys) stay neutral
        const base = hslToHex(
          220,
          Math.round(s),
          isDark ? (l > 50 ? 78 : 56) : l < 50 ? 38 : 56,
        );
        glow1 = hexToRgba(base, isDark ? 0.08 : 0.055);
        glow2 = hexToRgba(base, isDark ? 0.05 : 0.038);
        glow3 = hexToRgba(base, isDark ? 0.025 : 0.018);
      } else {
        const glowSat = Math.round(Math.min(92, Math.max(s * 0.85 + 15, 48)));
        const primary = hslToHex(h, glowSat, isDark ? 58 : 60);
        const secondary = hslToHex(
          (h + 28) % 360,
          Math.max(42, glowSat - 8),
          isDark ? 54 : 58,
        );
        const center = hslToHex(
          (h + 348) % 360,
          Math.max(40, glowSat - 12),
          isDark ? 56 : 60,
        );
        glow1 = hexToRgba(primary, isDark ? 0.125 : 0.075);
        glow2 = hexToRgba(secondary, isDark ? 0.08 : 0.05);
        glow3 = hexToRgba(center, isDark ? 0.038 : 0.024);
      }
    } else {
      const hue = Number(state.settings.themeHue ?? 205);
      const primary = hslToHex(hue, 82, isDark ? 58 : 60);
      const secondary = hslToHex((hue + 28) % 360, 72, isDark ? 54 : 58);
      const center = hslToHex((hue + 348) % 360, 68, isDark ? 56 : 60);
      glow1 = hexToRgba(primary, isDark ? 0.065 : 0.045);
      glow2 = hexToRgba(secondary, isDark ? 0.04 : 0.03);
      glow3 = hexToRgba(center, isDark ? 0.02 : 0.015);
    }

    const skipTransition = !ambientInitialized || immediate;
    if (skipTransition) {
      backdrop.classList.remove("ambient-ready");
    }

    backdrop.style.setProperty("--ambient-glow-1", glow1);
    backdrop.style.setProperty("--ambient-glow-2", glow2);
    backdrop.style.setProperty("--ambient-glow-3", glow3);
    backdrop.dataset.leaderColor = leaderHex || "";

    if (skipTransition) {
      void backdrop.offsetWidth;
      backdrop.classList.add("ambient-ready");
      ambientInitialized = true;
    }
  };

  const applyAccentTokens = (hue) => {
    applySharedAccentTokens(hue);
    if (ambientInitialized && currentAmbientLeaderHex === null) {
      updateAmbientBackdrop(null, { immediate: true });
    }
  };

  // Apply "light", "dark", or "system" theme classes and browser theme-color meta
  const applyTheme = (theme) => {
    const isDark =
      theme === "dark" ||
      (theme !== "light" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark-mode", isDark);
    document.documentElement.classList.toggle("light-mode", !isDark);
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute("content", isDark ? "#0d0e11" : "#f2f3f7");
    }
    if (Capacitor.isNativePlatform()) {
      StatusBar.setStyle({
        style: isDark ? StatusBarStyle.Dark : StatusBarStyle.Light,
      }).catch((err) => log.warn("StatusBar setStyle failed:", err));
      if (Capacitor.getPlatform() === "android") {
        StatusBar.setBackgroundColor({
          color: isDark ? "#0d0e11" : "#f2f3f7",
        }).catch(() => {
          /* ignored on Android 15+ edge-to-edge */
        });
      }
    }
    if (ambientInitialized) {
      updateAmbientBackdrop(currentAmbientLeaderHex, { immediate: true });
    }
  };

  // ------------------------------------------------------------------------
  // 2. Local Storage Synchronizer
  // ------------------------------------------------------------------------
  const loadStateFromStorage = async () => {
    if (isLabMode) {
      state.settings.theme = "dark";
      state.settings.layout = "grid";
      applyTheme(state.settings.theme);
      applyAccentTokens(state.settings.themeHue);
      return;
    }
    // Read each saved key on its own, so one that's unreadable doesn't keep
    // the others from loading. A key that fails is left alone (not
    // overwritten until the app next saves that part).
    const readSaved = async (key) => {
      try {
        const { value } = await Preferences.get({ key });
        return {
          ok: true,
          found: value !== null && value !== undefined,
          value: value ? JSON.parse(value) : null,
        };
      } catch (e) {
        log.error(`Failed to load saved ${key}`, e);
        return { ok: false, found: false, value: null };
      }
    };

    const savedCounters = await readSaved("counters-list");
    if (Array.isArray(savedCounters.value)) {
      state.counters = savedCounters.value.map((counter) => ({
        ...counter,
        label: counter.label || "",
      }));
    } else {
      state.counters = [];
      if (savedCounters.ok && !savedCounters.found) saveCounters();
    }

    const savedSettings = await readSaved("counters-settings");
    if (savedSettings.value && typeof savedSettings.value === "object") {
      state.settings = { ...state.settings, ...savedSettings.value };
    } else if (!savedSettings.found) {
      const legacyLayout = localStorage.getItem("counters-layout");
      if (legacyLayout) state.settings.layout = legacyLayout;
    }
    // Theme used to live only in localStorage; adopt it once, then Preferences is the source of truth
    if (!state.settings.theme) {
      state.settings.theme =
        localStorage.getItem("counters-theme") || "system";
      if (savedSettings.ok) saveSettings();
    }
    applyTheme(state.settings.theme);
    applyAccentTokens(state.settings.themeHue);
    localStorage.setItem("counters-layout", state.settings.layout);
    localStorage.setItem("counters-theme", state.settings.theme);
    localStorage.setItem("counters-theme-hue", String(state.settings.themeHue));

    if (state.settings.keepAwake) {
      KeepAwake.keepAwake().catch((err) =>
        log.warn("KeepAwake failed:", err),
      );
    }

    const savedHistory = await readSaved("counters-history");
    state.history = Array.isArray(savedHistory.value)
      ? savedHistory.value.map((entry) => ({
          ...entry,
          counterLabel: entry.counterLabel || "",
        }))
      : [];

    const savedHistoricCounters = await readSaved("counters-name-history");
    if (savedHistoricCounters.found) {
      state.historicCounters = normalizeHistoricCounters(
        savedHistoricCounters.value,
      );
    } else if (savedHistoricCounters.ok) {
      // Seed once for existing users upgrading with custom counters already on the board
      const baseTime = Date.now();
      const seeded = state.counters
        .filter((c) => !c.autoNamed && c.label && c.label.trim())
        .map((c, idx) => ({
          name: c.label.trim(),
          lastUsed: baseTime - idx,
          color: c.color,
        }));
      state.historicCounters = normalizeHistoricCounters(seeded);
      if (state.historicCounters.length > 0) {
        saveHistoricCounters();
      }
    }
  };

  const MAX_HISTORIC_COUNTERS = 20;

  const normalizeHistoricColor = (color) => {
    if (typeof color === "string" && color.startsWith("#")) return color;
    if (Number.isInteger(color) && color >= 0) return color;
    return undefined;
  };

  const normalizeHistoricCounters = (entries) => {
    if (!Array.isArray(entries)) return [];
    const sorted = entries
      .filter((e) => e && typeof e.name === "string" && e.name.trim())
      .map((e) => {
        const normalized = {
          name: e.name.trim(),
          lastUsed: Number.isFinite(e.lastUsed) ? e.lastUsed : 0,
        };
        const color = normalizeHistoricColor(e.color);
        if (color !== undefined) normalized.color = color;
        return normalized;
      })
      .sort((a, b) => b.lastUsed - a.lastUsed);

    const seen = new Set();
    const deduped = [];
    for (const entry of sorted) {
      const key = entry.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(entry);
      if (deduped.length >= MAX_HISTORIC_COUNTERS) break;
    }
    return deduped;
  };

  const saveCounters = () => {
    if (isLabMode) {
      window.__countersLabOnStateChange?.();
      return;
    }
    Preferences.set({
      key: "counters-list",
      // isNew is a transient render flag; persisting it replays the entry animation on next launch
      value: JSON.stringify(state.counters, (key, val) =>
        key === "isNew" ? undefined : val,
      ),
    });
  };

  const saveSettings = () => {
    if (isLabMode) {
      window.__countersLabOnStateChange?.();
      return;
    }
    Preferences.set({
      key: "counters-settings",
      value: JSON.stringify(state.settings),
    });
    // Mirrors read synchronously by the pre-load script in index.html to avoid a flash
    localStorage.setItem("counters-layout", state.settings.layout);
    localStorage.setItem("counters-theme", state.settings.theme);
    localStorage.setItem("counters-theme-hue", String(state.settings.themeHue));
  };

  const saveHistory = () => {
    if (isLabMode) return;
    Preferences.set({
      key: "counters-history",
      value: JSON.stringify(state.history),
    });
  };

  const saveHistoricCounters = () => {
    if (isLabMode) return;
    Preferences.set({
      key: "counters-name-history",
      value: JSON.stringify(state.historicCounters),
    });
  };

  const updateHistoricCountersTriggers = () => {
    const isEmpty = state.historicCounters.length === 0;
    $("#btn-empty-add-historic")?.classList.toggle("hidden", isEmpty);
    $("#menu-btn-add-historic")?.classList.toggle("hidden", isEmpty);
  };

  const upsertHistoricCounterName = (name, color, timestamp = Date.now()) => {
    const trimmed = String(name ?? "").trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    const filtered = state.historicCounters.filter(
      (entry) => entry.name.toLowerCase() !== lower,
    );
    const nextEntry = { name: trimmed, lastUsed: timestamp };
    const normalizedColor = normalizeHistoricColor(color);
    if (normalizedColor !== undefined) nextEntry.color = normalizedColor;
    state.historicCounters = normalizeHistoricCounters([
      nextEntry,
      ...filtered,
    ]);
    saveHistoricCounters();
    updateHistoricCountersTriggers();
  };

  const renameHistoricCounterName = (oldName, newName, color) => {
    const oldTrimmed = String(oldName ?? "").trim();
    const newTrimmed = String(newName ?? "").trim();
    if (oldTrimmed) {
      const oldLower = oldTrimmed.toLowerCase();
      const stillActive = state.counters.some(
        (c) => c.label.trim().toLowerCase() === oldLower,
      );
      if (!stillActive) {
        state.historicCounters = state.historicCounters.filter(
          (entry) => entry.name.toLowerCase() !== oldLower,
        );
      }
    }
    if (newTrimmed) {
      upsertHistoricCounterName(newTrimmed, color);
    } else {
      saveHistoricCounters();
      updateHistoricCountersTriggers();
    }
  };

  // Helper: Unique identifier that never collides in synchronous loops or frozen clocks
  let idSeq = 0;
  const createId = () =>
    crypto.randomUUID?.() || `${Date.now()}-${++idSeq}`;

  // Helper: Strip IEEE-754 floating-point drift (e.g. 0.1 + 0.2 -> 0.3)
  const cleanFloat = (num) => Number(Number(num).toPrecision(12));

  // Helper: Format large numbers with commas and up to 6 decimal places
  const formatNumber = (num) => {
    return Number(num).toLocaleString("en-US", { maximumFractionDigits: 6 });
  };

  // Helper: Escape HTML special chars before interpolating user text into HTML
  const escapeHtml = (str) =>
    String(str ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );

  // Helper: DOM Element Selectors
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => document.querySelectorAll(selector);

  // Helper: Get App Theme Hex Color
  const getThemeHex = () => hslToHex(state.settings.themeHue ?? 205, 94, 60);

  // Helper: Get Counter Hex Color
  // Colors are either a preset swatch index or a custom "#rrggbb" string
  const isCustomColor = (color) =>
    typeof color === "string" && color.startsWith("#");

  const getCounterHex = (counter) => {
    if (isCustomColor(counter.color)) {
      return counter.color;
    }
    const swatches = getSwatches();
    const presetSwatch = swatches[counter.color] || swatches[0];
    return presetSwatch.hex;
  };

  // Theme a bottom sheet with a counter color and readable text on it
  const setSheetTheme = (dialog, hex) => {
    dialog.style.setProperty("--sheet-theme", hex);
    dialog.style.setProperty("--sheet-text", getReadableTextColor(hex));
    dialog.style.setProperty("--sheet-ink-light", getInkOnLightTint(hex));
    // Matches the old 60% color, 40% white mix unless that's too dark
    dialog.style.setProperty("--sheet-ink-dark", getInkOnDarkTint(hex, 0.4));
    // Readable counter ink on --bg-tertiary controls (e.g. calculator quick-adds)
    dialog.style.setProperty(
      "--sheet-control-ink-light",
      /^#[0-9a-f]{6}$/i.test(hex)
        ? getReadableInk(hex, "#e9ebee", "#000000", 0.15)
        : "#000000",
    );
    dialog.style.setProperty(
      "--sheet-control-ink-dark",
      /^#[0-9a-f]{6}$/i.test(hex)
        ? getReadableInk(hex, "#21232c", "#ffffff", 0.3)
        : "#ffffff",
    );
  };

  // ------------------------------------------------------------------------
  // 3. Web Audio Tonal Synthesizer
  // ------------------------------------------------------------------------
  let audioCtx = null;

  const getAudioContext = () => {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    // Resume context if suspended (common browser security constraint)
    if (audioCtx.state === "suspended") {
      audioCtx.resume();
    }
    return audioCtx;
  };

  // Subtle clicks/beeps to ensure highly satisfying user interface
  const playClickSound = (
    freqStart = 550,
    freqEnd = 200,
    duration = 0.06,
    vol = 0.05,
  ) => {
    if (!state.settings.soundEnabled) return;
    try {
      const ctx = getAudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freqStart, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(
        freqEnd,
        ctx.currentTime + duration,
      );

      gain.gain.setValueAtTime(vol, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch (e) {
      log.warn("Audio Context failed to play", e);
    }
  };

  // Play a soft high-pitched success double chime
  const playSuccessSound = () => {
    if (!state.settings.soundEnabled) return;
    playClickSound(580, 580, 0.04, 0.04);
    setTimeout(() => {
      playClickSound(880, 880, 0.07, 0.04);
    }, 50);
  };

  // Play a descending slide for deletion or reset
  const playResetSound = () => {
    if (!state.settings.soundEnabled) return;
    playClickSound(300, 100, 0.18, 0.06);
  };

  // Play a low-frequency double thud for denied/blocked actions
  const playDeniedSound = () => {
    if (!state.settings.soundEnabled) return;
    playClickSound(240, 140, 0.06, 0.06);
    setTimeout(() => {
      playClickSound(190, 110, 0.07, 0.06);
    }, 80);
  };
  // Timer countdown beep (3, 2, 1)
  const playTimerBeep = () => {
    if (!state.settings.soundEnabled) return;
    playClickSound(800, 800, 0.06, 0.06);
  };

  // Timer finish: a deep "boop-boop" to follow the "beeps"
  const playTimerFinish = () => {
    if (!state.settings.soundEnabled) return;
    playClickSound(400, 400, 0.15, 0.06);
    setTimeout(() => {
      if (!state.settings.soundEnabled) return;
      playClickSound(400, 400, 0.15, 0.06);
    }, 200);
  };

  // Curated harmonic chords so every new finger harmonizes cleanly and rings clearly
  // on phone speakers. Light mode uses bright major triads (roots C4-G4); dark mode
  // uses deeper pure minor triads (roots D3-A3) with no relative-major 7th ambiguity.
  const PICKER_MAJOR_CHORDS = [
    { name: "C", notes: [60, 64, 67, 72, 76, 79, 84, 88] },
    { name: "D", notes: [62, 66, 69, 74, 78, 81, 86, 90] },
    { name: "Eb", notes: [63, 67, 70, 75, 79, 82, 87, 91] },
    { name: "E", notes: [64, 68, 71, 76, 80, 83, 88, 92] },
    { name: "F", notes: [65, 69, 72, 77, 81, 84, 89, 93] },
    { name: "G", notes: [67, 71, 74, 79, 83, 86, 91, 95] },
  ];

  const PICKER_MINOR_CHORDS = [
    { name: "Dm", notes: [50, 53, 57, 62, 65, 69, 74, 77] },
    { name: "Em", notes: [52, 55, 59, 64, 67, 71, 76, 79] },
    { name: "Fm", notes: [53, 56, 60, 65, 68, 72, 77, 80] },
    { name: "F#m", notes: [54, 57, 61, 66, 69, 73, 78, 81] },
    { name: "Gm", notes: [55, 58, 62, 67, 70, 74, 79, 82] },
    { name: "Am", notes: [57, 60, 64, 69, 72, 76, 81, 84] },
  ];

  const isPickerDarkMode = () =>
    document.documentElement.classList.contains("dark-mode");

  const getPickerChordBank = () =>
    isPickerDarkMode() ? PICKER_MINOR_CHORDS : PICKER_MAJOR_CHORDS;

  const midiToFreq = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

  // Shipped instruments live in palettes.js; lab mode may register a temporary candidate
  const PALETTE_INSTRUMENTS = { ...SHIPPED_PALETTE_INSTRUMENTS };

  const getActivePickerInstrument = () => {
    const base =
      PALETTE_INSTRUMENTS[state.settings.palette] || PALETTE_INSTRUMENTS.bold;
    if (!isPickerDarkMode()) return base;
    return {
      ...base,
      filterHz: Math.round(base.filterHz * 0.75),
      swellFilterHz: Math.round(base.swellFilterHz * 0.75),
    };
  };

  let pickerChordBus = null;
  let pickerChordFilter = null;
  const getPickerChordBus = () => {
    const ctx = getAudioContext();
    if (!pickerChordBus) {
      const busGain = ctx.createGain();
      busGain.gain.setValueAtTime(1, ctx.currentTime);
      let head = busGain;
      if (typeof ctx.createBiquadFilter === "function") {
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(
          getActivePickerInstrument().filterHz,
          ctx.currentTime,
        );
        filter.Q.setValueAtTime(
          getActivePickerInstrument().filterQ,
          ctx.currentTime,
        );
        head.connect(filter);
        head = filter;
        pickerChordFilter = filter;
      }
      if (typeof ctx.createDynamicsCompressor === "function") {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-16, ctx.currentTime);
        comp.knee.setValueAtTime(18, ctx.currentTime);
        comp.ratio.setValueAtTime(4, ctx.currentTime);
        head.connect(comp);
        comp.connect(ctx.destination);
      } else {
        head.connect(ctx.destination);
      }
      pickerChordBus = busGain;
    }
    return pickerChordBus;
  };

  const resetPickerChordSwell = () => {
    if (!pickerChordBus || !audioCtx) return;
    try {
      const now = audioCtx.currentTime;
      const inst = getActivePickerInstrument();
      pickerChordBus.gain.cancelScheduledValues(now);
      pickerChordBus.gain.setValueAtTime(
        Math.max(0.01, pickerChordBus.gain.value || 1),
        now,
      );
      pickerChordBus.gain.linearRampToValueAtTime(1, now + 0.06);
      if (pickerChordFilter) {
        pickerChordFilter.frequency.cancelScheduledValues(now);
        pickerChordFilter.frequency.setValueAtTime(
          Math.max(120, pickerChordFilter.frequency.value || inst.filterHz),
          now,
        );
        pickerChordFilter.frequency.linearRampToValueAtTime(
          inst.filterHz,
          now + 0.06,
        );
        pickerChordFilter.Q.setValueAtTime(inst.filterQ, now);
      }
    } catch {
      /* ignore */
    }
  };

  // Hold steady for the first part of the countdown, then swell smoothly during the final second
  const schedulePickerChordSwell = (countdownMs = 3000) => {
    if (!state.settings.soundEnabled) return;
    try {
      const ctx = getAudioContext();
      const bus = getPickerChordBus();
      const inst = getActivePickerInstrument();
      const now = ctx.currentTime;
      const totalSec = countdownMs / 1000;
      const swellStart = now + Math.max(0, totalSec - 1);
      const swellEnd = now + totalSec;
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(Math.max(0.01, bus.gain.value || 1), now);
      bus.gain.linearRampToValueAtTime(1, now + 0.06);
      bus.gain.setValueAtTime(1, Math.max(now + 0.06, swellStart));
      bus.gain.exponentialRampToValueAtTime(9.5, swellEnd);
      if (pickerChordFilter) {
        pickerChordFilter.Q.setValueAtTime(inst.filterQ, now);
        pickerChordFilter.frequency.cancelScheduledValues(now);
        pickerChordFilter.frequency.setValueAtTime(
          Math.max(120, pickerChordFilter.frequency.value || inst.filterHz),
          now,
        );
        pickerChordFilter.frequency.linearRampToValueAtTime(
          inst.filterHz,
          now + 0.06,
        );
        pickerChordFilter.frequency.setValueAtTime(
          inst.filterHz,
          Math.max(now + 0.06, swellStart),
        );
        pickerChordFilter.frequency.exponentialRampToValueAtTime(
          inst.swellFilterHz,
          swellEnd,
        );
      }
    } catch {
      /* ignore */
    }
  };

  // Sustained harmonic voice for a held finger: active palette instrument dropping to ~10% whisper until swell
  const startPickerVoice = (midi) => {
    if (!state.settings.soundEnabled || typeof midi !== "number") return null;
    try {
      const ctx = getAudioContext();
      const bus = getPickerChordBus();
      const inst = getActivePickerInstrument();
      const now = ctx.currentTime;
      const shiftedMidi = Math.min(96, midi + inst.octaveShift);
      const freq = midiToFreq(shiftedMidi);

      if (pickerChordFilter) {
        pickerChordFilter.Q.setValueAtTime(inst.filterQ, now);
        pickerChordFilter.frequency.setValueAtTime(inst.filterHz, now);
      }

      const voiceGain = ctx.createGain();
      voiceGain.gain.setValueAtTime(0.0008, now);
      voiceGain.gain.linearRampToValueAtTime(inst.peakVol, now + inst.attack);
      voiceGain.gain.exponentialRampToValueAtTime(
        inst.sustainVol,
        now + inst.decay,
      );
      voiceGain.connect(bus);

      const fundOsc = ctx.createOscillator();
      fundOsc.type = inst.fundType;
      fundOsc.frequency.setValueAtTime(freq, now);
      if (inst.detuneCents && fundOsc.detune) {
        fundOsc.detune.setValueAtTime(-inst.detuneCents, now);
      }
      fundOsc.connect(voiceGain);
      fundOsc.start(now);

      const overGain = ctx.createGain();
      overGain.gain.setValueAtTime(inst.overPeak, now);
      overGain.gain.exponentialRampToValueAtTime(
        inst.overSustain,
        now + inst.overDecay,
      );
      overGain.connect(voiceGain);

      const overOsc = ctx.createOscillator();
      overOsc.type = inst.overType;
      overOsc.frequency.setValueAtTime(freq * inst.overMult, now);
      if (inst.detuneCents && overOsc.detune) {
        overOsc.detune.setValueAtTime(inst.detuneCents, now);
      }
      overOsc.connect(overGain);
      overOsc.start(now);

      let stopped = false;
      return {
        stop(fadeSec = 0.12) {
          if (stopped) return;
          stopped = true;
          try {
            const t = ctx.currentTime;
            voiceGain.gain.cancelScheduledValues(t);
            voiceGain.gain.setValueAtTime(
              Math.max(0.0008, voiceGain.gain.value || inst.sustainVol),
              t,
            );
            voiceGain.gain.exponentialRampToValueAtTime(0.0005, t + fadeSec);
            fundOsc.stop(t + fadeSec + 0.02);
            overOsc.stop(t + fadeSec + 0.02);
          } catch {
            /* ignore */
          }
        },
      };
    } catch (e) {
      log.warn("Picker voice audio failed", e);
      return null;
    }
  };

  // Single plucked note voiced with the active palette's instrument
  const playPickerNote = (
    midi,
    { duration = 0.55, vol = 0.075, delay = 0 } = {},
  ) => {
    if (!state.settings.soundEnabled || typeof midi !== "number") return;
    try {
      const ctx = getAudioContext();
      const inst = getActivePickerInstrument();
      const startTime = ctx.currentTime + delay;
      const shiftedMidi = Math.min(96, midi + inst.octaveShift);
      const freq = midiToFreq(shiftedMidi);
      const scaledVol = vol * (inst.peakVol / 0.08);

      let dest = ctx.destination;
      if (typeof ctx.createBiquadFilter === "function") {
        const noteFilter = ctx.createBiquadFilter();
        noteFilter.type = "lowpass";
        noteFilter.frequency.setValueAtTime(inst.swellFilterHz, startTime);
        noteFilter.Q.setValueAtTime(inst.filterQ, startTime);
        noteFilter.connect(ctx.destination);
        dest = noteFilter;
      }

      const fundOsc = ctx.createOscillator();
      const fundGain = ctx.createGain();
      fundOsc.type = inst.fundType;
      fundOsc.frequency.setValueAtTime(freq, startTime);
      if (inst.detuneCents && fundOsc.detune) {
        fundOsc.detune.setValueAtTime(-inst.detuneCents, startTime);
      }
      fundGain.gain.setValueAtTime(0.0008, startTime);
      fundGain.gain.linearRampToValueAtTime(
        scaledVol,
        startTime + inst.attack,
      );
      fundGain.gain.exponentialRampToValueAtTime(
        0.0008,
        startTime + duration,
      );
      fundOsc.connect(fundGain);
      fundGain.connect(dest);
      fundOsc.start(startTime);
      fundOsc.stop(startTime + duration + 0.02);

      const overOsc = ctx.createOscillator();
      const overGain = ctx.createGain();
      overOsc.type = inst.overType;
      overOsc.frequency.setValueAtTime(freq * inst.overMult, startTime);
      if (inst.detuneCents && overOsc.detune) {
        overOsc.detune.setValueAtTime(inst.detuneCents, startTime);
      }
      overGain.gain.setValueAtTime(0.0005, startTime);
      overGain.gain.linearRampToValueAtTime(
        scaledVol * inst.overPeak,
        startTime + inst.attack,
      );
      overGain.gain.exponentialRampToValueAtTime(
        0.0005,
        startTime + duration * 0.65,
      );
      overOsc.connect(overGain);
      overGain.connect(dest);
      overOsc.start(startTime);
      overOsc.stop(startTime + duration * 0.65 + 0.02);
    } catch (e) {
      log.warn("Picker note audio failed", e);
    }
  };

  // Crisp harmonic pop tuned to a defeated pointer's note and active palette instrument
  const playPickerPop = (midi) => {
    if (!state.settings.soundEnabled || typeof midi !== "number") return;
    const inst = getActivePickerInstrument();
    const freq = midiToFreq(Math.min(96, midi + inst.octaveShift));
    const { startMult, endMult, dur, vol } = inst.pop;
    playClickSound(freq * startMult, freq * endMult, dur, vol);
  };

  // Chord resolution strum: brisk ascending major in light mode, brooding descending minor in dark mode
  const playPickerResolve = (chord) => {
    if (!state.settings.soundEnabled || !chord?.notes?.length) return;
    const [root, third, fifth] = chord.notes;
    const isDark = isPickerDarkMode();
    const arpeggio = isDark
      ? [root + 12, fifth, third, root]
      : [root, third, fifth, root + 12];
    const step = isDark ? 0.065 : 0.045;
    const duration = isDark ? 0.9 : 0.75;
    arpeggio.forEach((midi, idx) => {
      playPickerNote(midi, {
        duration,
        vol: 0.065,
        delay: idx * step,
      });
    });
  };

  // Short 3-note triad preview when selecting a palette in Settings (major in light, minor in dark)
  const playPickerInstrumentPreview = () => {
    if (!state.settings.soundEnabled) return;
    const isDark = isPickerDarkMode();
    const notes = isDark ? [57, 60, 64] : [60, 64, 67];
    const step = isDark ? 0.065 : 0.055;
    notes.forEach((midi, idx) => {
      playPickerNote(midi, {
        duration: idx === notes.length - 1 ? 0.45 : 0.32,
        vol: 0.065,
        delay: idx * step,
      });
    });
  };

  // Desktop Chrome/Edge expose navigator.vibrate but have no motor, so on the
  // web only offer haptics when the primary pointer is a finger
  const supportsWebVibrate = () =>
    typeof navigator !== "undefined" &&
    typeof navigator.vibrate === "function" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;

  const supportsHaptics = () => Capacitor.isNativePlatform() || supportsWebVibrate();

  const webVibrate = (pattern) => {
    try {
      navigator.vibrate(pattern);
    } catch {
      /* ignore */
    }
  };

  const playHaptic = async (style = ImpactStyle.Light) => {
    if (!state.settings.hapticsEnabled || !supportsHaptics()) return;
    if (!Capacitor.isNativePlatform()) {
      let pattern = 15;
      if (style === ImpactStyle.Heavy || style === NotificationType.Error) {
        pattern = [40, 30, 80];
      } else if (
        style === ImpactStyle.Medium ||
        style === NotificationType.Warning ||
        style === NotificationType.Success
      ) {
        pattern = 25;
      }
      webVibrate(pattern);
      return;
    }
    try {
      if (Object.values(NotificationType).includes(style)) {
        await Haptics.notification({ type: style });
      } else {
        await Haptics.impact({ style });
      }
    } catch (err) {
      log.warn("Haptics failed", err);
    }
  };

  const playSelectionHaptic = async () => {
    if (!state.settings.hapticsEnabled || !supportsHaptics()) return;
    if (!Capacitor.isNativePlatform()) {
      webVibrate(8);
      return;
    }
    try {
      await Haptics.selectionStart();
      await Haptics.selectionChanged();
      await Haptics.selectionEnd();
    } catch (err) {
      log.warn("Selection haptic failed", err);
    }
  };

  // Play a randomized rumbling white noise block for rolling dice
  const playDiceSound = () => {
    if (!state.settings.soundEnabled) return;
    try {
      const ctx = getAudioContext();
      const bufferSize = ctx.sampleRate * 0.15; // 150ms buffer
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);

      // Populate buffer with randomized white noise
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      const noiseSource = ctx.createBufferSource();
      noiseSource.buffer = buffer;

      // Filter the white noise to sound like heavy rolling dice clicking together
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(450, ctx.currentTime);
      filter.Q.setValueAtTime(3.0, ctx.currentTime);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);

      noiseSource.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      noiseSource.start();
    } catch (e) {
      log.warn("Failed to generate noise source", e);
    }
  };

  // ------------------------------------------------------------------------
  // 5. Toast Notification System
  // ------------------------------------------------------------------------
  let toastTimeout = null;

  // Announce a message to screen readers via the polite live region.
  // Clear first so repeating the same text is still announced.
  const announce = (message) => {
    const announcer = $("#sr-announcer");
    if (!announcer) return;
    announcer.textContent = "";
    requestAnimationFrame(() => {
      announcer.textContent = message;
    });
  };

  const announceValue = (counter) => {
    announce(`${counter.label}: ${formatNumber(counter.value)}`);
  };

  let toastDuration = 2500;

  const hideToast = () => {
    $("#toast-wrapper")?.classList.add("hidden");
    const toastAction = $("#toast-action");
    if (toastAction) toastAction.hidden = true;
  };

  const scheduleToastHide = () => {
    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(hideToast, toastDuration);
  };

  const showToast = (message, options = {}) => {
    const toast = $("#toast-wrapper");
    const toastText = $("#toast-text");
    const toastAction = $("#toast-action");

    if (!toast || !toastText) return;

    toastText.textContent = message;

    const { actionLabel, onAction, duration = 2500 } = options;
    if (toastAction) {
      if (actionLabel && typeof onAction === "function") {
        toastAction.textContent = actionLabel;
        toastAction.hidden = false;
        toastAction.onclick = () => {
          if (toastTimeout) clearTimeout(toastTimeout);
          hideToast();
          onAction();
        };
      } else {
        toastAction.hidden = true;
        toastAction.onclick = null;
      }
    }

    toast.classList.remove("hidden");
    toastDuration = duration;
    scheduleToastHide();
  };

  // Keep an actionable toast (e.g. Undo) up while it's hovered or focused, so
  // keyboard and screen reader users have time to reach it
  const setupToast = () => {
    const toastAction = $("#toast-action");
    if (!toastAction) return;
    const pause = () => {
      if (toastTimeout) clearTimeout(toastTimeout);
    };
    toastAction.addEventListener("pointerenter", pause);
    toastAction.addEventListener("focusin", pause);
    toastAction.addEventListener("pointerleave", scheduleToastHide);
    toastAction.addEventListener("focusout", scheduleToastHide);
  };

  // ------------------------------------------------------------------------
  // 6. Confirm Dialog System
  // ------------------------------------------------------------------------
  let confirmCallback = null;

  const showConfirmDialog = (message, onConfirm) => {
    const dialog = $("#confirm-dialog");
    const msgEl = $("#confirm-dialog-message");
    if (!dialog || !msgEl) return;

    msgEl.textContent = message;
    confirmCallback = onConfirm;
    openDialog(dialog);
  };

  const setupConfirmDialog = () => {
    const dialog = $("#confirm-dialog");
    if (!dialog) return;

    $("#confirm-btn-ok")?.addEventListener("click", () => {
      if (confirmCallback) confirmCallback();
      dialog.close();
    });

    $("#confirm-btn-cancel")?.addEventListener("click", () => {
      dialog.close();
    });
  };

  // ------------------------------------------------------------------------
  // 7. Dynamic View Renderers (Counters List, Leader Top Bar)
  // ------------------------------------------------------------------------

  // Re-calculate the leader bar metrics (Highest, Lowest, or Total value)
  const renderLeaderBar = () => {
    const leaderContainer = $("#header-leader-container");
    const leaderText = $("#header-leader-text");

    if (!leaderContainer || !leaderText) return;
    if (state.counters.length === 0) {
      leaderContainer.classList.add("leader-empty");
      leaderContainer.inert = true;
      leaderText.textContent = "";
      updateAmbientBackdrop(null);
      return;
    }

    leaderContainer.classList.remove("leader-empty");
    leaderContainer.inert = state.currentTab !== "counters";

    const type = state.settings.topBarContent;
    const icon = leaderContainer.querySelector(".leader-icon svg");

    if (type === "total") {
      const totalValue = cleanFloat(
        state.counters.reduce((sum, item) => sum + item.value, 0),
      );
      leaderContainer.style.removeProperty("--leader-color");
      leaderContainer.style.removeProperty("--leader-bg");
      leaderContainer.style.removeProperty("--leader-border");
      leaderContainer.style.removeProperty("--leader-ink-light");
      leaderContainer.style.removeProperty("--leader-ink-border");
      leaderContainer.style.removeProperty("--leader-ink-dark");
      leaderContainer.style.removeProperty("--leader-ink-dark-border");
      icon.innerHTML = `<path d="M19 18v2H5v-2l6-6-6-6V4h14v2h-9.35L14 12l-4.35 6H19z"/>`;
      leaderText.textContent = `Total: ${formatNumber(totalValue)}`;
      updateAmbientBackdrop(null);
      return;
    }

    // Highest or lowest value. Sort is stable, so ties go to the counter shown first.
    const isLowest = type === "lowest";
    const leader = [...state.counters].sort((a, b) =>
      isLowest ? a.value - b.value : b.value - a.value,
    )[0];
    const themeHex = getCounterHex(leader);
    leaderContainer.style.setProperty("--leader-color", themeHex);
    leaderContainer.style.setProperty("--leader-bg", `${themeHex}15`);
    leaderContainer.style.setProperty("--leader-border", `${themeHex}40`);
    const inkLight = getInkOnLightTint(themeHex);
    leaderContainer.style.setProperty("--leader-ink-light", inkLight);
    leaderContainer.style.setProperty("--leader-ink-border", `${inkLight}4d`);
    const inkDark = getInkOnDarkTint(themeHex);
    leaderContainer.style.setProperty("--leader-ink-dark", inkDark);
    leaderContainer.style.setProperty("--leader-ink-dark-border", `${inkDark}4d`);
    icon.innerHTML = isLowest
      ? `<path d="M11 16.172V4h2v12.172l5.364-5.364 1.414 1.414L12 20l-7.778-7.778 1.414-1.414L11 16.172z"/>`
      : `<path d="M13 7.828V20h-2V7.828l-5.364 5.364-1.414-1.414L12 4l7.778 7.778-1.414 1.414L13 7.828z"/>`;
    leaderText.textContent = leader.label;
    updateAmbientBackdrop(themeHex);
  };

  // Compile individual counter card templates into the wrapper list
  const renderCountersList = () => {
    const listWrapper = $("#counters-list-wrapper");
    const emptyState = $("#empty-state-view");

    if (!listWrapper || !emptyState) return;

    if (state.counters.length === 0) {
      listWrapper.innerHTML = "";
      listWrapper.style.display = "none";
      emptyState.classList.remove("hidden");
      renderLeaderBar();
      const tabCounters = $("#tab-counters");
      if (tabCounters) tabCounters.scrollTop = 0;
      return;
    }

    listWrapper.style.display = "";
    emptyState.classList.add("hidden");

    // Reflect drag-enabled state on the wrapper for CSS cursor targeting
    listWrapper.setAttribute(
      "data-drag-enabled",
      state.settings.autoSort ? "false" : "true",
    );

    // 1. Capture current focus before rendering
    let focusedCounterId = null;
    let focusedSelector = null;
    if (document.activeElement) {
      const card = document.activeElement.closest(".counter-card");
      if (card) {
        focusedCounterId = card.getAttribute("data-counter-id");
        if (document.activeElement.classList.contains("card-direct-zone-minus"))
          focusedSelector = ".card-direct-zone-minus";
        else if (document.activeElement.classList.contains("card-value-body"))
          focusedSelector = ".card-value-body";
        else if (
          document.activeElement.classList.contains("card-direct-zone-plus")
        )
          focusedSelector = ".card-direct-zone-plus";
        else if (document.activeElement.classList.contains("card-header"))
          focusedSelector = ".card-header";
      }
    }

    // Inject rendered HTML for each array item
    listWrapper.innerHTML = state.counters
      .map((counter) => {
        const cardThemeHex = getCounterHex(counter);
        const cardText = getReadableTextColor(cardThemeHex);
        const swatchClass = isCustomColor(counter.color)
          ? ""
          : `card-color-${getSwatches()[counter.color] ? counter.color : 0}`;
        const isNewClass = counter.isNew ? " animate-entry" : "";
        delete counter.isNew;
        // Name the counter in every control so screen readers can tell cards apart
        const name = escapeHtml(counter.label);
        const step = formatNumber(counter.increment || 1);
        return `
        <div class="counter-card ${swatchClass}${isNewClass}" data-counter-id="${
          counter.id
        }" style="--card-theme: ${cardThemeHex}; --card-text: ${cardText}; --card-label-text: ${getHeaderTextColor(cardThemeHex, cardText)}; view-transition-name: counter-${counter.id};">
          <!-- Card Top Info Bar -->
          <div class="card-header" role="button" tabindex="0" aria-label="Edit ${name}">
            <span class="counter-label">${name}</span>
          </div>
          
          <div class="card-body-wrapper">
            <!-- Card Direct Click decrement zone -->
            <div class="card-direct-zone card-direct-zone-minus" aria-label="Subtract ${step} from ${name}" tabindex="0" role="button">−</div>
            
            <!-- Middle Display -->
            <div class="card-value-body" tabindex="0" role="button" aria-label="${name}: ${formatNumber(counter.value)}. Open calculator">
              <span class="value-display">${formatNumber(counter.value)}</span>
            </div>
            
            <!-- Card Direct Click increment zone -->
            <div class="card-direct-zone card-direct-zone-plus" aria-label="Add ${step} to ${name}" tabindex="0" role="button">+</div>
          </div>
        </div>
      `;
      })
      .join("");

    renderLeaderBar();

    // 2. Restore focus
    if (focusedCounterId && focusedSelector) {
      const newCard = document.querySelector(
        `.counter-card[data-counter-id="${focusedCounterId}"]`,
      );
      if (newCard) {
        const elToFocus = newCard.querySelector(focusedSelector);
        if (elToFocus) elToFocus.focus();
      }
    }
  };

  // ------------------------------------------------------------------------
  // 8. Auto Sorting With Debounce Delay
  // ------------------------------------------------------------------------
  const performAutoSortNow = () => {
    if (!state.settings.autoSort) return;
    if (state.settings.topBarContent === "lowest") {
      state.counters.sort((a, b) => a.value - b.value);
    } else {
      state.counters.sort((a, b) => b.value - a.value);
    }
    saveCounters();
    
    // View Transitions struggle with <dialog> backdrops and Top Layer z-indexes. 
    // If a menu is open, just do an instant re-render to avoid visual glitches.
    if (document.startViewTransition && !document.querySelector("dialog[open]")) {
      document.startViewTransition(() => renderCountersList());
    } else {
      renderCountersList();
    }
  };

  const triggerAutoSortWithDebounce = () => {
    if (!state.settings.autoSort) return;

    if (state.autoSortTimeout) {
      clearTimeout(state.autoSortTimeout);
    }

    state.autoSortTimeout = setTimeout(() => {
      performAutoSortNow();
    }, 3000); // 3 seconds delay so cards do not jump while being actively tapped!
  };

  // ------------------------------------------------------------------------
  // 8b. Card Drag-and-Drop Reorder (active only when auto-sort is disabled)
  // ------------------------------------------------------------------------
  let headerHoldSuppressedClick = false;

  const setupCardDragDrop = () => {
    const listWrapper = $("#counters-list-wrapper");
    if (!listWrapper) return;

    let dragState = null; // Tracks active drag session
    let pendingDrag = null; // Tracks pending hold before drag activates
    let pendingDragTimer = null;
    let headerHoldTimer = null;
    let headerHoldActive = false;
    let headerHoldPointerId = null;
    let headerHoldStartX = 0;
    let headerHoldStartY = 0;
    let suppressUntilRelease = false;

    // Cancel holds that haven't turned into an auto-sort warning or a drag yet
    const cancelHeaderHold = () => {
      headerHoldActive = false;
      if (headerHoldTimer) {
        clearTimeout(headerHoldTimer);
        headerHoldTimer = null;
      }
    };
    const cancelPendingDrag = () => {
      if (pendingDragTimer) {
        clearTimeout(pendingDragTimer);
        pendingDragTimer = null;
      }
      pendingDrag = null;
    };
    const cancelHoldsFor = (pointerId) => {
      if (headerHoldActive && pointerId === headerHoldPointerId) {
        cancelHeaderHold();
      }
      if (pendingDrag && pointerId === pendingDrag.pointerId) {
        cancelPendingDrag();
      }
    };

    const getCardEls = () => [
      ...listWrapper.querySelectorAll(
        ".counter-card:not(.drag-placeholder):not(.dragging)",
      ),
    ];

    // Creates a pixel-perfect clone of the dragged card to float under pointer
    const createGhost = (sourceCard, offsetX, offsetY) => {
      const rect = sourceCard.getBoundingClientRect();
      const ghost = sourceCard.cloneNode(true);
      ghost.removeAttribute("data-counter-id");
      ghost.setAttribute("aria-hidden", "true");
      ghost.classList.add("drag-ghost");
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      ghost.style.viewTransitionName = "none";
      ghost.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0) rotate(1.5deg) scale(1.03)`;
      document.body.appendChild(ghost);
      return { ghost, offsetX, offsetY };
    };
    // Moves the ghost to follow the pointer
    const moveGhost = (ghost, clientX, clientY, offsetX, offsetY) => {
      const x = clientX - offsetX;
      const y = clientY - offsetY;
      ghost.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(1.5deg) scale(1.03)`;
    };

    // Infers which slot (before which card) the pointer is hovering over
    const getDropTarget = (clientX, clientY) => {
      const cards = getCardEls();
      for (const card of cards) {
        const rect = card.getBoundingClientRect();
        
        if (state.settings.layout === "grid") {
          // If pointer is above this card's row, insert before it
          if (clientY < rect.top) return card;
          
          // If pointer is within this card's row vertically, check horizontal midpoint
          if (clientY <= rect.bottom) {
            const midX = rect.left + rect.width / 2;
            if (clientX < midX) return card;
          }
        } else {
          // List mode: 1D vertical check
          const midY = rect.top + rect.height / 2;
          if (clientY < midY) return card;
        }
      }
      return null; // Insert at end
    };

    // Inserts or moves the placeholder to show the drop position
    const movePlaceholder = (placeholder, beforeCard) => {
      if (beforeCard) {
        listWrapper.insertBefore(placeholder, beforeCard);
      } else {
        listWrapper.appendChild(placeholder);
      }
    };

    listWrapper.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const header = e.target.closest(".card-header");
      if (!header) return;
      // Skip if tapping a button inside the header
      if (e.target.closest("button")) return;

      if (state.settings.autoSort) {
        headerHoldActive = true;
        headerHoldPointerId = e.pointerId;
        headerHoldStartX = e.clientX;
        headerHoldStartY = e.clientY;
        if (headerHoldTimer) clearTimeout(headerHoldTimer);
        headerHoldTimer = setTimeout(() => {
          if (!headerHoldActive) return;
          headerHoldActive = false;
          // Swallow the click that the eventual release generates, however long
          // the press lasts (cleared shortly after release below)
          headerHoldSuppressedClick = true;
          suppressUntilRelease = true;

          const card = header.closest(".counter-card");
          if (card) {
            card.classList.remove("shake-denied");
            void card.offsetWidth;
            card.classList.add("shake-denied");
            setTimeout(() => card.classList.remove("shake-denied"), 350);
          }

          showToast("🚫 Auto-sorting enabled");
          playDeniedSound();
          playHaptic(NotificationType.Error);
        }, 500);
        return;
      }

      const card = header.closest(".counter-card");
      if (!card) return;

      // Hold threshold (350ms) to distinguish intentional drag from swiping
      if (pendingDragTimer) clearTimeout(pendingDragTimer);
      pendingDrag = {
        card,
        header,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        currentX: e.clientX,
        currentY: e.clientY,
        target: e.target,
      };

      pendingDragTimer = setTimeout(() => {
        if (!pendingDrag) return;
        const p = pendingDrag;
        pendingDrag = null;
        pendingDragTimer = null;

        // If the entry animation is still running, strip it immediately
        // so that getBoundingClientRect captures the true un-transformed bounds.
        if (p.card.classList.contains("animate-entry")) {
          p.card.classList.remove("animate-entry");
        }

        // Measure pointer offset relative to card top-left
        const rect = p.card.getBoundingClientRect();
        const offsetX = p.currentX - rect.left;
        const offsetY = p.currentY - rect.top;

        const { ghost } = createGhost(p.card, offsetX, offsetY);

        // Placeholder mimics the card's dimensions
        const placeholder = document.createElement("div");
        placeholder.className = "drag-placeholder";
        placeholder.style.height = `${rect.height}px`;
        placeholder.style.minHeight = `${rect.height}px`;
        listWrapper.insertBefore(placeholder, p.card);

        // Capture pointer first BEFORE hiding the original card to prevent browser pointer cancel!
        try {
          listWrapper.setPointerCapture(p.pointerId);
        } catch {
          /* ignore */
        }

        p.card.classList.add("dragging");
        playHaptic(ImpactStyle.Medium);

        headerHoldSuppressedClick = true;
        setTimeout(() => {
          headerHoldSuppressedClick = false;
        }, 400);

        dragState = {
          card: p.card,
          ghost,
          placeholder,
          offsetX,
          offsetY,
          moved: false,
          target: p.target,
        };

        // Disable tab slider scrolling while dragging
        const tabsSlider = $("#tabs-slider");
        if (tabsSlider) tabsSlider.style.overflowX = "hidden";
      }, 350);
    });

    listWrapper.addEventListener("pointermove", (e) => {
      if (headerHoldActive && e.pointerId === headerHoldPointerId) {
        const dist = Math.hypot(
          e.clientX - headerHoldStartX,
          e.clientY - headerHoldStartY,
        );
        if (dist > 15) cancelHeaderHold();
      }

      if (pendingDrag && e.pointerId === pendingDrag.pointerId) {
        const dist = Math.hypot(
          e.clientX - pendingDrag.startX,
          e.clientY - pendingDrag.startY,
        );
        // If movement exceeds tolerance before timer fires, cancel drag so horizontal swipe can happen
        if (dist > 15) {
          cancelPendingDrag();
        } else {
          pendingDrag.currentX = e.clientX;
          pendingDrag.currentY = e.clientY;
        }
      }

      if (!dragState) return;
      dragState.moved = true;

      moveGhost(
        dragState.ghost,
        e.clientX,
        e.clientY,
        dragState.offsetX,
        dragState.offsetY,
      );

      const before = getDropTarget(e.clientX, e.clientY);
      if (before !== dragState.placeholder.nextElementSibling) {
        const prevPositions = cardPositions();
        movePlaceholder(dragState.placeholder, before);
        flipCardsFrom(prevPositions, { durationMs: 240 });
        playSelectionHaptic();
      }
    });

    const settleGhostIntoCard = (ghost, counterId) => {
      const droppedCard = listWrapper.querySelector(
        `.counter-card[data-counter-id="${counterId}"]`,
      );
      if (droppedCard && !prefersReducedMotion()) {
        const targetRect = droppedCard.getBoundingClientRect();
        const fromTransform = ghost.style.transform;
        droppedCard.style.opacity = "0";
        ghost
          .animate(
            [
              { transform: fromTransform },
              {
                transform: `translate3d(${targetRect.left}px, ${targetRect.top}px, 0) rotate(0deg) scale(1)`,
              },
            ],
            {
              duration: 170,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              fill: "forwards",
            },
          )
          .finished.catch(() => {
            /* ignore */
          })
          .finally(() => {
            droppedCard.style.opacity = "";
            ghost.remove();
          });
      } else {
        ghost.remove();
      }
    };

    const endDrag = (e) => {
      cancelHoldsFor(e.pointerId);
      if (!dragState) return;

      const { card, ghost, placeholder, moved, target } = dragState;
      dragState = null;

      // Restore tab slider scrolling
      const tabsSlider = $("#tabs-slider");
      if (tabsSlider) tabsSlider.style.overflowX = "";

      card.classList.remove("dragging");

      if (!moved) {
        // Treat no-movement as a cancelled drag — just remove ghost & placeholder
        ghost.remove();
        placeholder.remove();
        const counterId = card.getAttribute("data-counter-id");

        // A hold that never moved is a tap. With pointer capture the native
        // click lands on the list rather than the card, so open the editor
        // here and swallow that click.
        if (target && target.closest(".card-header")) {
          openEditCounterDetails(counterId);
        }

        return;
      }

      // A real drag just ended: swallow the click the release generates so it
      // doesn't fall through to the header-tap handler and open the editor.
      // Same suppression flags as the long-press path (cleared after release).
      headerHoldSuppressedClick = true;
      suppressUntilRelease = true;

      // Compute new order from DOM (placeholder position = drop slot)
      const allChildren = [...listWrapper.children];
      const placeholderIdx = allChildren.indexOf(placeholder);
      placeholder.remove();

      // Determine original index to remove from
      const counterId = card.getAttribute("data-counter-id");
      const fromIdx = state.counters.findIndex((c) => c.id === counterId);
      if (fromIdx === -1) {
        ghost.remove();
        return;
      }

      // Count how many real cards are before the placeholder position to get target index
      let seen = 0;
      for (let i = 0; i < allChildren.length; i++) {
        if (i === placeholderIdx) break;
        const child = allChildren[i];
        if (
          child !== card &&
          child !== placeholder &&
          child.classList.contains("counter-card")
        ) {
          seen++;
        }
      }
      const toIdx = Math.max(0, Math.min(seen, state.counters.length - 1));

      if (fromIdx !== toIdx) {
        const [movedItem] = state.counters.splice(fromIdx, 1);
        state.counters.splice(toIdx, 0, movedItem);
        saveCounters();
      }
      renderCountersList();
      settleGhostIntoCard(ghost, counterId);
      playHaptic(ImpactStyle.Light);
      playClickSound(500, 650, 0.06, 0.04);
    };

    listWrapper.addEventListener("pointerup", endDrag);
    listWrapper.addEventListener("pointercancel", (e) => {
      cancelHoldsFor(e.pointerId);
      if (!dragState) return;
      dragState.ghost.remove();
      dragState.card.classList.remove("dragging");
      dragState.placeholder.remove();
      dragState = null;
      
      const tabsSlider = $("#tabs-slider");
      if (tabsSlider) tabsSlider.style.overflowX = "";
      renderCountersList();
    });

    // After a denied long press, stop suppressing once the release's own click
    // has had its chance to fire, so the next real tap works. Listen on window
    // so a release outside the list still counts.
    const endSuppressionAfterRelease = () => {
      if (!suppressUntilRelease) return;
      suppressUntilRelease = false;
      setTimeout(() => {
        headerHoldSuppressedClick = false;
      }, 100);
    };
    window.addEventListener("pointerup", endSuppressionAfterRelease, true);
    window.addEventListener("pointercancel", endSuppressionAfterRelease, true);

    // Capture-phase click listener to suppress accidental click/edit-dialog after long press
    listWrapper.addEventListener(
      "click",
      (e) => {
        if (headerHoldSuppressedClick) {
          headerHoldSuppressedClick = false;
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
        }
      },
      true,
    );
  };

  // ------------------------------------------------------------------------
  // 9. History Log Renderer
  // ------------------------------------------------------------------------
  const renderHistory = () => {
    const listWrapper = $("#history-items-wrapper");
    const emptyView = $("#history-empty-view");

    if (!listWrapper || !emptyView) return;

    if (state.history.length === 0) {
      listWrapper.innerHTML = "";
      emptyView.classList.remove("hidden");
      return;
    }

    emptyView.classList.add("hidden");
    listWrapper.innerHTML = state.history
      .map((logItem) => {
        const themeHex =
          logItem.color === "system"
            ? "var(--accent-color)"
            : getCounterHex(logItem);

        return `
        <div class="history-item" style="--history-theme: ${themeHex}">
          <div class="history-badge"></div>
          <div class="history-details">
            <div class="history-row-top">
              <span class="history-counter">${escapeHtml(logItem.counterLabel)}</span>
              <span class="history-time">${logItem.timestamp}</span>
            </div>
            <div class="history-row-bottom">
              <span class="history-event">${logItem.actionLabel}</span>
              <span class="history-progression">${logItem.progression}</span>
            </div>
          </div>
        </div>
      `;
      })
      .join("");
  };

  // ------------------------------------------------------------------------
  // 10. Navigation / Tab Switching
  // ------------------------------------------------------------------------
  const TABS = ["counters", "dice", "timer", "picker"];
  let isProgrammaticTabScroll = false;
  let programmaticTabTimeout = null;
  let resetPicker = () => {};

  const syncHeaderScrollProgress = (slider) => {
    if (!slider) return;
    const width = slider.clientWidth;
    if (!width) return;
    const raw = Math.min(1, Math.max(0, slider.scrollLeft / width));
    // Smoothstep S-curve: gentle start and end as Counters slides away or back
    const eased = raw * raw * (3 - 2 * raw);
    const visibility = 1 - eased;
    $(".app-header")?.style.setProperty("--counters-visibility", visibility.toFixed(4));
  };

  let activeTitleAnim = null;
  const crossFadeHeaderTitle = (viewTitle, nextTitle) => {
    if (!viewTitle || viewTitle.textContent === nextTitle) return;
    const container = viewTitle.parentElement;
    if (container) {
      container.querySelectorAll(".app-title-ghost").forEach((el) => el.remove());
    }
    if (activeTitleAnim) {
      activeTitleAnim.cancel();
      activeTitleAnim = null;
    }

    if (prefersReducedMotion() || typeof viewTitle.animate !== "function") {
      viewTitle.textContent = nextTitle;
      return;
    }

    const prevTitle = viewTitle.textContent;
    if (container && prevTitle) {
      const ghost = document.createElement("span");
      ghost.className = "app-title-ghost";
      ghost.setAttribute("aria-hidden", "true");
      ghost.textContent = prevTitle;
      container.appendChild(ghost);

      const exitAnim = ghost.animate(
        [
          { opacity: 1, transform: "translateY(0)" },
          { opacity: 0, transform: "translateY(-3px)" },
        ],
        {
          duration: 240,
          easing: "cubic-bezier(0.4, 0, 0.2, 1)",
          fill: "forwards",
        },
      );
      exitAnim.onfinish = () => ghost.remove();
      exitAnim.oncancel = () => ghost.remove();
    }

    viewTitle.textContent = nextTitle;
    activeTitleAnim = viewTitle.animate(
      [
        { opacity: 0, transform: "translateY(3px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      {
        duration: 280,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
      },
    );
    activeTitleAnim.onfinish = () => {
      activeTitleAnim = null;
    };
    activeTitleAnim.oncancel = () => {
      activeTitleAnim = null;
    };
  };

  const updateTabUI = (tabId) => {
    if (state.currentTab === tabId) return;
    const prevTab = state.currentTab;
    state.currentTab = tabId;
    if (prevTab === "picker") {
      resetPicker({ immediate: true });
    }
    playSelectionHaptic();

    // Update footer button active class and roving tabindex
    $$("[data-tab-btn]").forEach((btn) => {
      const isActive = btn.getAttribute("data-tab-btn") === tabId;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
      btn.setAttribute("tabindex", isActive ? "0" : "-1");
    });

    // Keep off-screen panels out of the keyboard Tab order
    $$(".tab-content").forEach((panel) => {
      panel.inert = panel.id !== "tab-" + tabId;
    });

    // Keep Counters-only header controls out of tab order when off-tab
    const isCountersTab = tabId === "counters";
    $(".app-header")?.setAttribute("data-active-tab", tabId);
    $$(".counters-only-control").forEach((control) => {
      const isLeaderEmpty =
        control.id === "header-leader-container" && state.counters.length === 0;
      control.inert = !isCountersTab || isLeaderEmpty;
    });
    const pickerModeBtn = $("#header-picker-mode");
    if (pickerModeBtn) {
      pickerModeBtn.inert = tabId !== "picker";
    }

    // Update Topbar View Title with soft cross-fade
    const viewTitle = $("#app-view-title");
    if (viewTitle) {
      let nextTitle = "Counters";
      if (tabId === "dice") nextTitle = "Dice";
      else if (tabId === "timer") nextTitle = "Timer";
      else if (tabId === "picker") nextTitle = "Picker";
      crossFadeHeaderTitle(viewTitle, nextTitle);
    }
  };

  const switchTab = (tabId) => {
    isProgrammaticTabScroll = true;
    if (programmaticTabTimeout) clearTimeout(programmaticTabTimeout);
    programmaticTabTimeout = setTimeout(() => {
      isProgrammaticTabScroll = false;
      programmaticTabTimeout = null;
    }, 450);

    updateTabUI(tabId);

    // Smoothly scroll the native snap container to the target tab
    const slider = $("#tabs-slider");
    const target = document.getElementById("tab-" + tabId);
    if (slider && target) {
      const scrollTargetX = target.offsetLeft - slider.offsetLeft;
      const instant = prefersReducedMotion();
      slider.scrollTo({
        left: scrollTargetX,
        behavior: instant ? "instant" : "smooth",
      });
      if (instant) {
        $(".app-header")?.style.setProperty(
          "--counters-visibility",
          tabId === "counters" ? "1" : "0",
        );
      }
    }
  };

  // ------------------------------------------------------------------------
  // 11. Options Overlay Dialog logic
  // ------------------------------------------------------------------------
  const openOptionsDialog = () => {
    // Sync dialog display to state configs before showing
    $("#options-auto-sort").checked = state.settings.autoSort;

    if (state.settings.layout === "grid") {
      $("#layout-opt-grid").classList.add("active");
      $("#layout-opt-list").classList.remove("active");
    } else {
      $("#layout-opt-list").classList.add("active");
      $("#layout-opt-grid").classList.remove("active");
    }

    const type = state.settings.topBarContent;
    $(`#topbar-opt-highest`).classList.toggle("active", type === "highest");
    $(`#topbar-opt-lowest`).classList.toggle("active", type === "lowest");
    $(`#topbar-opt-total`).classList.toggle("active", type === "total");

    openDialog($("#options-dialog"));
  };

  const setupOptionsDialog = () => {
    const dialog = $("#options-dialog");
    if (!dialog) return;

    // Open view options when clicking on the leader container (top left)
    $("#header-leader-container")?.addEventListener("click", openOptionsDialog);

    // Handle standard layout button switches
    $("#layout-opt-list").addEventListener("click", () => {
      state.settings.layout = "list";
      document.documentElement.setAttribute("data-layout", "list");
      $("#layout-opt-list").classList.add("active");
      $("#layout-opt-grid").classList.remove("active");
      saveSettings();
      renderCountersList();
      playClickSound();
      playSelectionHaptic();
    });

    $("#layout-opt-grid").addEventListener("click", () => {
      state.settings.layout = "grid";
      document.documentElement.setAttribute("data-layout", "grid");
      $("#layout-opt-grid").classList.add("active");
      $("#layout-opt-list").classList.remove("active");
      saveSettings();
      renderCountersList();
      playClickSound();
      playSelectionHaptic();
    });

    // Top Bar content settings options
    ["highest", "lowest", "total"].forEach((option) => {
      $(`#topbar-opt-${option}`).addEventListener("click", () => {
        state.settings.topBarContent = option;
        $(`#topbar-opt-highest`).classList.toggle(
          "active",
          option === "highest",
        );
        $(`#topbar-opt-lowest`).classList.toggle("active", option === "lowest");
        $(`#topbar-opt-total`).classList.toggle("active", option === "total");
        saveSettings();
        renderLeaderBar();
        if (state.settings.autoSort) {
          performAutoSortNow();
        }
        playClickSound();
        playSelectionHaptic();
      });
    });

    // Auto sort toggles
    $("#options-auto-sort").addEventListener("change", (e) => {
      state.settings.autoSort = e.target.checked;
      saveSettings();
      if (state.settings.autoSort) {
        performAutoSortNow();
      } else {
        renderCountersList();
      }
      playClickSound();
      playSelectionHaptic();
    });
  };

  // ------------------------------------------------------------------------
  // 12. Calculator Dialog Sheet Logic (Accumulating math value)
  // ------------------------------------------------------------------------
  const updateNumpadDisplayDOM = () => {
    const displayEl = $("#calc-numpad-display");
    const subBtn = $("#calc-numpad-btn-subtract");
    const addBtn = $("#calc-numpad-btn-add");

    const valStr = state.calcNumpadValue;
    if (displayEl) {
      displayEl.textContent = valStr || "0";
      displayEl.classList.toggle("placeholder", !valStr);
    }

    const val = parseFloat(valStr || "0");
    if (subBtn) {
      subBtn.textContent =
        !val || isNaN(val) ? "Subtract" : `Subtract ${formatNumber(val)}`;
    }
    if (addBtn) {
      addBtn.textContent =
        !val || isNaN(val) ? "Add" : `Add ${formatNumber(val)}`;
    }
  };

  // Presets follow the ± toggle; it resets to + each time the sheet opens
  const updateQuickSignDOM = () => {
    const minus = state.calcQuickSign === "minus";
    const toggle = $("#calc-quick-sign");
    if (toggle) {
      toggle.setAttribute("aria-pressed", minus ? "true" : "false");
      toggle.classList.toggle("is-minus", minus);
    }
    $$("#calc-quick-add-container button[data-quick-val]").forEach((btn) => {
      const val = parseFloat(btn.getAttribute("data-quick-val"));
      btn.textContent = `${minus ? "−" : "+"}${formatNumber(val)}`;
    });
  };

  const openCalculator = (counterId, { byKeyboard = false } = {}) => {
    const counter = state.counters.find((c) => c.id === counterId);
    const dialog = $("#calculator-dialog");
    if (!counter || !dialog) return;

    state.activeCounterIdForCalc = counterId;
    state.calcPendingOperation = "plus";
    state.calcOpenedByKeyboard = byKeyboard;
    state.calcNumpadValue = "";
    state.calcQuickSign = "plus";
    updateQuickSignDOM();

    const hexColor = getCounterHex(counter);
    const titleEl = $("#calc-dialog-title");
    titleEl.textContent = `${counter.label}: ${formatNumber(counter.value)}`;

    updateNumpadDisplayDOM();
    setSheetTheme(dialog, hexColor);
    openDialog(dialog);
    // Opened from the keyboard, focus stayed on the card behind the sheet, so
    // typed digits never arrived. Put it on Add: digits still type, Enter adds.
    if (byKeyboard) $("#calc-numpad-btn-add")?.focus({ preventScroll: true });
    playClickSound(600, 700, 0.08, 0.05);
  };

  const setupCalculatorDialog = () => {
    const dialog = $("#calculator-dialog");
    if (!dialog) return;

    // Add or subtract an amount from the active counter, then close
    const applyToActiveCounter = (amount) => {
      const counter = state.counters.find(
        (c) => c.id === state.activeCounterIdForCalc,
      );
      if (!counter) return;

      const oldValue = counter.value;
      const signedDelta =
        state.calcPendingOperation === "plus" ? amount : -amount;
      counter.value = cleanFloat(counter.value + signedDelta);
      saveCounters();

      const label =
        signedDelta > 0 ? `+${formatNumber(amount)}` : `−${formatNumber(amount)}`;
      addHistoryLog(counter, label, oldValue, counter.value);
      announceValue(counter);

      dialog.close();
      renderCountersList();
      triggerAutoSortWithDebounce();
      playSuccessSound();
    };

    // Quick-add buttons apply instantly
    $("#calc-quick-add-container").addEventListener("click", (e) => {
      if (e.target.closest("#calc-quick-sign")) {
        playHaptic(ImpactStyle.Light);
        playClickSound();
        state.calcQuickSign = state.calcQuickSign === "minus" ? "plus" : "minus";
        updateQuickSignDOM();
        return;
      }
      const btn = e.target.closest("button[data-quick-val]");
      if (!btn) return;
      playHaptic(ImpactStyle.Light);
      const amount = parseFloat(btn.getAttribute("data-quick-val") || "0");
      if (amount !== 0) {
        state.calcPendingOperation = state.calcQuickSign;
        applyToActiveCounter(amount);
      }
    });

    // Number pad key clicks
    $("#calc-numpad-grid")?.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-key]");
      if (!btn) return;
      playHaptic(ImpactStyle.Light);
      playClickSound();

      const key = btn.getAttribute("data-key");
      if (key === "clear") {
        state.calcNumpadValue = "";
      } else if (key === ".") {
        if (!state.calcNumpadValue.includes(".")) {
          state.calcNumpadValue = state.calcNumpadValue
            ? `${state.calcNumpadValue}.`
            : "0.";
        }
      } else if (/^[0-9]$/.test(key)) {
        if (state.calcNumpadValue.length < 10) {
          if (state.calcNumpadValue === "0") {
            state.calcNumpadValue = key;
          } else {
            state.calcNumpadValue += key;
          }
        }
      }
      updateNumpadDisplayDOM();
    });

    // Number pad backspace
    $("#calc-numpad-backspace")?.addEventListener("click", () => {
      playHaptic(ImpactStyle.Light);
      playClickSound();
      if (state.calcNumpadValue) {
        state.calcNumpadValue = state.calcNumpadValue.slice(0, -1);
        updateNumpadDisplayDOM();
      }
    });

    // Number pad Add button
    $("#calc-numpad-btn-add")?.addEventListener("click", () => {
      playHaptic(ImpactStyle.Medium);
      const amount = parseFloat(state.calcNumpadValue || "0");
      if (isNaN(amount) || amount === 0) {
        dialog.close();
        return;
      }
      state.calcPendingOperation = "plus";
      applyToActiveCounter(amount);
    });

    // Number pad Subtract button
    $("#calc-numpad-btn-subtract")?.addEventListener("click", () => {
      playHaptic(ImpactStyle.Medium);
      const amount = parseFloat(state.calcNumpadValue || "0");
      if (isNaN(amount) || amount === 0) {
        dialog.close();
        return;
      }
      state.calcPendingOperation = "minus";
      applyToActiveCounter(amount);
    });

    // Physical keyboard support for calculator dialog
    window.addEventListener("keydown", (e) => {
      if (!dialog.open) return;
      if (e.isComposing) return;
      // Leave browser and OS shortcuts alone (Ctrl/⌘ + minus zooms out, + C copies)
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        playHaptic(ImpactStyle.Light);
        playClickSound();
        if (state.calcNumpadValue.length < 10) {
          if (state.calcNumpadValue === "0") {
            state.calcNumpadValue = e.key;
          } else {
            state.calcNumpadValue += e.key;
          }
          updateNumpadDisplayDOM();
        }
      } else if (e.key === ".") {
        e.preventDefault();
        playHaptic(ImpactStyle.Light);
        playClickSound();
        if (!state.calcNumpadValue.includes(".")) {
          state.calcNumpadValue = state.calcNumpadValue
            ? `${state.calcNumpadValue}.`
            : "0.";
          updateNumpadDisplayDOM();
        }
      } else if (e.key === "Backspace") {
        e.preventDefault();
        playHaptic(ImpactStyle.Light);
        playClickSound();
        if (state.calcNumpadValue) {
          state.calcNumpadValue = state.calcNumpadValue.slice(0, -1);
          updateNumpadDisplayDOM();
        }
      } else if (e.key.toLowerCase() === "c") {
        e.preventDefault();
        playHaptic(ImpactStyle.Light);
        playClickSound();
        state.calcNumpadValue = "";
        updateNumpadDisplayDOM();
      } else if (e.key === "+") {
        e.preventDefault();
        $("#calc-numpad-btn-add")?.click();
      } else if (e.key === "-") {
        e.preventDefault();
        $("#calc-numpad-btn-subtract")?.click();
      } else if (e.key === "Enter") {
        // Enter on a focused button (Subtract, C, a quick-add) presses that
        // button. Enter from outside the sheet is the one that just opened it
        // from a card, and must not immediately submit and close it.
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest("button")) return;
        if (target && target !== document.body && !dialog.contains(target)) return;
        e.preventDefault();
        $("#calc-numpad-btn-add")?.click();
      }
    });

    dialog.addEventListener("close", () => {
      if (!state.calcOpenedByKeyboard) {
        const blurActive = () => {
          const active = document.activeElement;
          if (active && active.classList.contains("card-value-body")) {
            active.blur();
          }
        };
        blurActive();
        queueMicrotask(blurActive);
        requestAnimationFrame(blurActive);
      }
    });
  };

  // Each card's on-screen box, by counter id, before a change re-renders them
  const cardPositions = () => {
    const positions = {};
    $$("#counters-list-wrapper .counter-card:not(.dragging):not(.drag-ghost)").forEach(
      (card) => {
        const id = card.getAttribute("data-counter-id");
        if (id) positions[id] = card.getBoundingClientRect();
      },
    );
    return positions;
  };

  // Spring each re-rendered card from where it was (see cardPositions) into
  // its new place. Shared by shuffle, drag-reorder, and delete.
  const flipCardsFrom = (firstPositions, { durationMs = 450 } = {}) => {
    if (prefersReducedMotion()) return;
    $$("#counters-list-wrapper .counter-card:not(.dragging):not(.drag-ghost)").forEach(
      (card) => {
        const first = firstPositions[card.getAttribute("data-counter-id")];
        if (!first) return;
        const last = card.getBoundingClientRect();
        const deltaX = first.left - last.left;
        const deltaY = first.top - last.top;
        if (!deltaX && !deltaY) return;

        // INVERT: move the card back to its old position instantly
        card.style.transition = "none";
        card.style.transform = `translate(${deltaX}px, ${deltaY}px)`;
        card.style.zIndex = "10";

        // PLAY: animate to its new position
        requestAnimationFrame(() => {
          void card.offsetWidth; // Force reflow
          card.style.transition = `transform ${durationMs}ms cubic-bezier(0.34, 1.56, 0.64, 1)`;
          card.style.transform = "translate(0, 0)";

          setTimeout(() => {
            card.style.zIndex = "";
            card.style.transition = "";
            card.style.transform = "";
          }, durationMs);
        });
      },
    );
  };

  // Tumble a copy of a card off screen in front of everything, so the card
  // itself can leave the layout at once while the others slide into its place.
  // tilt, drop, and drift are the random ranges (deg, px, px) on top of the base motion.
  const tumbleCardOut = (
    cardEl,
    { delay = 0, tilt = 30, drop = 50, drift = 80 } = {},
  ) => {
    const rect = cardEl.getBoundingClientRect();
    const ghost = cardEl.cloneNode(true);
    ghost.removeAttribute("data-counter-id");
    ghost.classList.remove("animate-entry");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    Object.assign(ghost.style, {
      position: "fixed",
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: "0",
      zIndex: "150", // over the header and nav, under the toast
      pointerEvents: "none",
      viewTransitionName: "none",
    });
    document.body.append(ghost);

    const rotateDir = Math.random() > 0.5 ? 1 : -1;
    const rotateAngle = 25 + Math.random() * tilt;
    const dropY = 180 + Math.random() * drop;
    const dropX = (Math.random() - 0.5) * drift;
    ghost.style.transformOrigin = rotateDir > 0 ? "top left" : "top right";
    ghost
      .animate(
        [
          { transform: "none", opacity: 1 },
          { opacity: 1, offset: 0.2 },
          {
            transform: `translate(${dropX}px, ${dropY}px) rotate(${rotateDir * rotateAngle}deg)`,
            opacity: 0,
          },
        ],
        {
          duration: 500,
          delay: delay * 1000,
          easing: "cubic-bezier(0.55, 0.085, 0.68, 0.53)",
          fill: "backwards",
        },
      )
      .finished.catch(() => {
        /* ignore */
      })
      .finally(() => ghost.remove());
  };

  // Count each card's value up or down from what it showed (fromValues: id ->
  // value) to its current value, slightly staggered, with a small pop as each
  // lands. A card stops counting if anything else changes it meanwhile.
  const countCardsFrom = (fromValues, { delay = 0 } = {}) => {
    if (prefersReducedMotion()) return;
    const DURATION = 600;
    const decimals = (n) => (String(n).split(".")[1] || "").length;
    const cards = [...$$(".counter-card")].filter((card) => {
      const id = card.getAttribute("data-counter-id");
      const counter = state.counters.find((c) => c.id === id);
      return counter && id in fromValues && fromValues[id] !== counter.value;
    });
    const stagger = Math.min(50, 250 / Math.max(cards.length, 1));

    cards.forEach((card, i) => {
      const id = card.getAttribute("data-counter-id");
      const from = fromValues[id];
      const to = state.counters.find((c) => c.id === id).value;
      const places = Math.max(decimals(from), decimals(to));
      const display = card.querySelector(".value-display");
      if (!display) return;
      let shown = formatNumber(from);
      display.textContent = shown;
      let start = null;

      const tick = (now) => {
        // Re-rendered (e.g. Undo) or changed by a tap: leave it be
        if (!display.isConnected || display.textContent !== shown) return;
        start ??= now + delay + i * stagger;
        const p = Math.min(1, Math.max(0, (now - start) / DURATION));
        const eased = 1 - (1 - p) ** 3;
        shown = formatNumber(
          p < 1 ? Number((from + (to - from) * eased).toFixed(places)) : to,
        );
        display.textContent = shown;
        if (p < 1) {
          requestAnimationFrame(tick);
        } else {
          display.animate(
            [
              { transform: "scale(1)" },
              { transform: "scale(1.15)", offset: 0.4 },
              { transform: "scale(1)" },
            ],
            { duration: 260, easing: "ease-out" },
          );
        }
      };
      requestAnimationFrame(tick);
    });
  };

  // ------------------------------------------------------------------------
  // 13. Main Menu & Points to Win Logic
  // ------------------------------------------------------------------------
  const detectMobileWebPlatform = () => {
    if (Capacitor.isNativePlatform()) return null;

    const uaData = navigator.userAgentData;
    const ua = navigator.userAgent || "";

    if (uaData?.platform === "Android" || /Android/i.test(ua)) {
      return "android";
    }

    if (
      uaData?.platform === "iOS" ||
      /iPhone|iPod|iPad/i.test(ua) ||
      (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
    ) {
      return "ios";
    }

    if (
      uaData?.mobile === true ||
      window.matchMedia?.("(pointer: coarse) and (hover: none)")?.matches
    ) {
      return "unknown";
    }

    return null;
  };

  const setupMainMenuDialog = () => {
    const dialog = $("#main-menu-dialog");
    const openBtn = $("#btn-open-options");
    if (!dialog || !openBtn) return;

    openBtn.addEventListener("click", () => {
      openDialog(dialog);
    });

    $("#menu-btn-open-settings")?.addEventListener("click", () => {
      dialog.close();
      const settingsDialog = $("#settings-dialog");
      if (settingsDialog) {
        loadSettingsIntoDOM();
        openDialog(settingsDialog);
      }
    });

    $("#menu-btn-open-display-options")?.addEventListener("click", () => {
      dialog.close();
      openOptionsDialog();
    });

    $("#menu-btn-reset-counters")?.addEventListener("click", () => {
      dialog.close();
      if (state.counters.length === 0) return;
      showConfirmDialog(
        "Reset all counters to their base target values?",
        () => {
          const prevValues = state.counters.map((c) => ({
            id: c.id,
            value: c.value,
          }));
          const addedLogIds = [];
          const droppedLogs = [];
          state.counters.forEach((counter) => {
            const oldValue = counter.value;
            counter.value = counter.resetValue || 0;
            const dropped = addHistoryLog(
              counter,
              "Reset counter",
              oldValue,
              counter.value,
            );
            if (state.history[0]) addedLogIds.push(state.history[0].id);
            if (dropped) droppedLogs.push(dropped);
          });
          saveCounters();

          renderCountersList();
          triggerAutoSortWithDebounce();
          // Count down once the confirm sheet has mostly slid away
          countCardsFrom(
            Object.fromEntries(prevValues.map(({ id, value }) => [id, value])),
            { delay: 250 },
          );

          showToast("All counters reset", {
            actionLabel: "Undo",
            duration: 5000,
            onAction: () => {
              prevValues.forEach(({ id, value }) => {
                const c = state.counters.find((x) => x.id === id);
                if (c) c.value = value;
              });
              // Remove the "Reset counter" history entries — the reset never happened
              undoHistoryEntries(addedLogIds, droppedLogs);
              saveCounters();
              renderCountersList();
              renderHistory();
              triggerAutoSortWithDebounce();
              showToast("Counters restored");
            },
          });
          playResetSound();
          playHaptic(ImpactStyle.Medium);
        },
      );
    });

    $("#menu-btn-add-historic")?.addEventListener("click", () => {
      dialog.close();
      openHistoricCountersDialog();
    });

    $("#menu-btn-shuffle-counters")?.addEventListener("click", () => {
      dialog.close();
      if (state.counters.length === 0) return;

      if (state.autoSortTimeout) {
        clearTimeout(state.autoSortTimeout);
        state.autoSortTimeout = null;
      }

      // FIRST: Capture current positions for FLIP animation
      const firstPositions = cardPositions();

      // Capture original order
      const originalOrder = state.counters.map((c) => c.id).join(",");

      // Fisher-Yates shuffle
      for (let i = state.counters.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [state.counters[i], state.counters[j]] = [
          state.counters[j],
          state.counters[i],
        ];
      }

      // Turn off auto-sort if it's on, otherwise it will just sort itself back
      if (state.settings.autoSort) {
        state.settings.autoSort = false;
        $("#options-auto-sort").checked = false;
        saveSettings();
      }

      saveCounters();
      renderCountersList(); // Renders new DOM elements

      // LAST, INVERT, PLAY
      flipCardsFrom(firstPositions);

      const newOrder = state.counters.map((c) => c.id).join(",");

      if (state.counters.length >= 2 && originalOrder === newOrder) {
        showToast("Perfect shuffle!\nExact same order!");
        confetti({
          particleCount: 150,
          disableForReducedMotion: true,
          spread: 80,
          origin: { y: 0.6 },
        });
      } else {
        showToast("Counters shuffled");
      }

      playClickSound();
    });

    $("#menu-btn-share-counters")?.addEventListener("click", async () => {
      dialog.close();
      if (state.counters.length === 0) {
        showToast("No counters to share");
        return;
      }

      const lines = ["Counters"];
      state.counters.forEach((counter) => {
        lines.push(`${counter.label}: ${formatNumber(counter.value)}`);
      });
      const text = lines.join("\n");

      // Prefer the native share sheet (includes Copy on iOS/Android)
      if (typeof navigator.share === "function") {
        try {
          // Note: no title param — it renders as a duplicate header above
          // the text in the share sheet, which already starts with one.
          await navigator.share({ text });
        } catch (e) {
          // User dismissed the share sheet — not an error
          if (e && e.name !== "AbortError") {
            log.warn("Share failed:", e);
          }
        }
        return;
      }

      // Fallback: copy to clipboard
      try {
        await navigator.clipboard.writeText(text);
        showToast("Copied to clipboard");
      } catch (e) {
        log.warn("Clipboard write failed, trying legacy copy:", e);
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand("copy");
          showToast("Copied to clipboard");
        } catch {
          showToast("Could not share counters");
        }
        ta.remove();
      }
    });

    $("#menu-btn-delete-all")?.addEventListener("click", () => {
      dialog.close();
      if (state.counters.length === 0) return;
      showConfirmDialog("Are you sure you want to delete all counters?", () => {
        if (state.autoSortTimeout) {
          clearTimeout(state.autoSortTimeout);
          state.autoSortTimeout = null;
        }
        // Cards tumble out in a cascade (capped so long lists don't drag on)
        // while the empty state rises in behind the last one
        const cards = [...$$(".counter-card")];
        let lastLeavesMs = 0;
        if (!prefersReducedMotion()) {
          const stagger = Math.min(0.06, 0.6 / cards.length);
          cards.forEach((cardEl, index) => {
            tumbleCardOut(cardEl, {
              delay: index * stagger,
              tilt: 45,
              drop: 80,
              drift: 120,
            });
          });
          lastLeavesMs = ((cards.length - 1) * stagger + 0.5) * 1000;
        }

        const deletedCounters = state.counters;
        const deletedHistory = state.history;
        state.counters = [];
        state.history = [];
        saveCounters();
        saveHistory();
        renderCountersList();
        renderHistory();

        if (lastLeavesMs) {
          const emptyDelay = Math.max(0, lastLeavesMs - 300);
          const emptyAnimOpts = {
            duration: 450,
            delay: emptyDelay,
            easing: "cubic-bezier(0.34, 1.56, 0.64, 1)",
            fill: "backwards",
          };
          const emptyKeyframes = [
            { opacity: 0, transform: "translateY(24px) scale(0.96)" },
            { opacity: 1, transform: "none" },
          ];
          $("#empty-state-view .empty-state-intro")?.animate(
            emptyKeyframes,
            emptyAnimOpts,
          );
          $("#btn-empty-placeholder-icon")?.animate(
            emptyKeyframes,
            emptyAnimOpts,
          );
          const historicBtn = $("#btn-empty-add-historic");
          if (historicBtn && !historicBtn.classList.contains("hidden")) {
            historicBtn.animate(emptyKeyframes, emptyAnimOpts);
          }
        }

        showToast("All counters deleted", {
          actionLabel: "Undo",
          duration: 5000,
          onAction: () => {
            state.counters = deletedCounters;
            state.history = deletedHistory;
            saveCounters();
            saveHistory();
            renderCountersList();
            renderHistory();
            showToast("Counters restored");
          },
        });
        playResetSound();
        playHaptic(ImpactStyle.Medium);
      });
    });

    const mobilePlatform = detectMobileWebPlatform();
    const storeDivider = $("#menu-app-store-divider");
    const appStoreLink = $("#menu-link-app-store");
    const googlePlayLink = $("#menu-link-google-play");
    if (mobilePlatform) {
      storeDivider?.classList.remove("hidden");
      if (mobilePlatform === "ios" || mobilePlatform === "unknown") {
        appStoreLink?.classList.remove("hidden");
      }
      if (mobilePlatform === "android" || mobilePlatform === "unknown") {
        googlePlayLink?.classList.remove("hidden");
      }
    }
    appStoreLink?.addEventListener("click", () => dialog.close());
    googlePlayLink?.addEventListener("click", () => dialog.close());
  };

  // Populate dynamic quick-add grids inside calculator overlay
  const populateCalculatorQuickAdds = () => {
    const container = $("#calc-quick-add-container");
    if (!container) return;

    const rows = Math.max(1, Math.ceil(state.settings.quickAddValues.length / 3));
    container.innerHTML =
      `<button type="button" class="quick-sign-toggle" id="calc-quick-sign" aria-pressed="false" aria-label="Subtract preset amounts" style="grid-row: span ${rows}">` +
      `<span class="quick-sign-plus" aria-hidden="true">+</span>` +
      `<span class="quick-sign-minus" aria-hidden="true">−</span>` +
      `</button>` +
      state.settings.quickAddValues
        .map((val) => {
          return `<button data-quick-val="${val}">+${formatNumber(val)}</button>`;
        })
        .join("");
    updateQuickSignDOM();
  };

  // ------------------------------------------------------------------------
  // 13. Edit / Add counter Panel Logic
  // ------------------------------------------------------------------------
  const setActiveEditSwatch = (activeSwatch) => {
    $$(".palette-swatch").forEach((s) => {
      const isActive = s === activeSwatch;
      s.classList.toggle("active", isActive);
      if (s.tagName === "BUTTON") {
        s.setAttribute("aria-pressed", isActive ? "true" : "false");
      }
    });
  };

  // Render preset swatches as accessible buttons in the active palette's hue order
  const renderEditPaletteSwatches = () => {
    const paletteContainer = $("#edit-palette-container");
    if (!paletteContainer) return;
    paletteContainer.innerHTML =
      getSwatchesInDisplayOrder()
        .map(
          (swatch) => `
          <button type="button" class="palette-swatch ${swatch.class}" data-color-id="${swatch.id}" aria-label="${swatch.name}" aria-pressed="false" style="background-color: ${swatch.hex}"></button>
        `,
        )
        .join("") +
      `
          <div class="palette-swatch custom-color-picker" data-color-id="custom">
            <svg aria-hidden="true" class="custom-color-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <path d="M11 11V5h2v6h6v2h-6v6h-2v-6H5v-2z" />
            </svg>
            <input type="color" id="edit-custom-color" aria-label="Custom color picker">
          </div>
        `;
  };

  // Update Move up / Move down visibility and disabled states for non-drag reordering (#23)
  const syncEditReorderControls = () => {
    const row = $("#edit-reorder-row");
    const upBtn = $("#edit-btn-move-up");
    const downBtn = $("#edit-btn-move-down");
    if (!row || !upBtn || !downBtn) return;

    if (state.settings.autoSort || state.counters.length < 2) {
      row.hidden = true;
      return;
    }

    const idx = state.counters.findIndex(
      (c) => c.id === state.activeCounterIdForEdit,
    );
    if (idx === -1) {
      row.hidden = true;
      return;
    }

    row.hidden = false;
    upBtn.disabled = idx === 0;
    downBtn.disabled = idx === state.counters.length - 1;
  };

  const setupEditCounterDialog = () => {
    const dialog = $("#edit-counter-dialog");
    const form = $("#edit-counter-form");

    if (!dialog || !form) return;

    // Auto-select text on focus/tap for input fields. Deferred so it lands
    // after a tap places the cursor, which would otherwise undo the selection.
    form.querySelectorAll("input").forEach((input) => {
      input.addEventListener("focus", () => {
        const valueAtFocus = input.value;
        setTimeout(() => {
          // select() also focuses, so skip it if focus moved to another field.
          // Also skip it if typing already started, or it would select (and the
          // next key would replace) what was just typed.
          if (document.activeElement === input && input.value === valueAtFocus) {
            input.select();
          }
        }, 50);
      });
    });

    // Compile Palette Grid circular swatches
    const paletteContainer = $("#edit-palette-container");
    if (paletteContainer) {
      renderEditPaletteSwatches();

      // Swatch Click bind
      paletteContainer.addEventListener("click", (e) => {
        const swatch = e.target.closest(".palette-swatch");
        if (!swatch) return;

        setActiveEditSwatch(swatch);

        // Dynamically update sheet theme color
        const colorId = swatch.getAttribute("data-color-id");
        if (colorId === "custom") {
          const customInput = $("#edit-custom-color");
          if (customInput) setSheetTheme(dialog, customInput.value);
        } else {
          const swatches = getSwatches();
          const swatchData = swatches[parseInt(colorId, 10)] || swatches[0];
          setSheetTheme(dialog, swatchData.hex);
        }

        playClickSound();
        playSelectionHaptic();
      });

      paletteContainer.addEventListener("input", (e) => {
        if (e.target.id !== "edit-custom-color") return;
        const swatch = e.target.closest(".palette-swatch");
        if (swatch) {
          swatch.style.backgroundColor = e.target.value;
          setActiveEditSwatch(swatch);
          setSheetTheme(dialog, e.target.value);
        }
      });
    }

    // Non-drag counter reordering (#23)
    const moveActiveCounter = (delta) => {
      if (state.settings.autoSort) return;
      const fromIdx = state.counters.findIndex(
        (c) => c.id === state.activeCounterIdForEdit,
      );
      const toIdx = fromIdx + delta;
      if (fromIdx === -1 || toIdx < 0 || toIdx >= state.counters.length) return;

      const wasFocusedOnUp = document.activeElement?.id === "edit-btn-move-up";
      const wasFocusedOnDown =
        document.activeElement?.id === "edit-btn-move-down";

      const firstPositions = cardPositions();
      const [movedCounter] = state.counters.splice(fromIdx, 1);
      state.counters.splice(toIdx, 0, movedCounter);
      saveCounters();
      renderCountersList();
      flipCardsFrom(firstPositions);
      syncEditReorderControls();

      // If keyboard focus was on a move button that just hit the end and became
      // disabled, keep focus in the pair by shifting to the opposite button.
      if (wasFocusedOnUp && $("#edit-btn-move-up")?.disabled) {
        $("#edit-btn-move-down")?.focus();
      } else if (wasFocusedOnDown && $("#edit-btn-move-down")?.disabled) {
        $("#edit-btn-move-up")?.focus();
      }

      announce(
        `${movedCounter.label} moved to position ${toIdx + 1} of ${state.counters.length}`,
      );
      playHaptic(ImpactStyle.Light);
      playClickSound(500, 650, 0.06, 0.04);
    };

    $("#edit-btn-move-up")?.addEventListener("click", () =>
      moveActiveCounter(-1),
    );
    $("#edit-btn-move-down")?.addEventListener("click", () =>
      moveActiveCounter(1),
    );

    // Set by the "Reset to N" button just before it submits the form
    let resetRequested = false;

    // Form submission (Save counter adjustments or Add counter)
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      playHaptic(ImpactStyle.Medium);

      const selectedSwatch = $(".palette-swatch.active");
      let colorId = 0;
      if (selectedSwatch) {
        const dataColorId = selectedSwatch.getAttribute("data-color-id");
        if (dataColorId === "custom") {
          colorId = $("#edit-custom-color").value;
        } else {
          colorId = parseInt(dataColorId, 10);
        }
      }

      const label = $("#edit-label").value.trim();
      const increment = cleanFloat(
        parseFloat($("#edit-increment").value || "1"),
      );
      const resetValue = cleanFloat(
        parseFloat($("#edit-reset-val").value || "0"),
      );
      // "Reset to N" saves the other edits too, with the value set to N
      const isReset = resetRequested;
      resetRequested = false;
      const value = isReset
        ? resetValue
        : cleanFloat(parseFloat($("#edit-value-input-details").value || "0"));

      // Edit existing counter
      const counter = state.counters.find(
        (c) => c.id === state.activeCounterIdForEdit,
      );
      const valueBefore = counter?.value;
      if (counter) {
        const oldValue = counter.value;
        const oldLabel = counter.label;
        const oldColor = counter.color;
        const wasAutoNamed = Boolean(counter.autoNamed);
        if (label !== counter.label) delete counter.autoNamed;
        counter.label = label;
        counter.value = value;
        counter.color = colorId;
        counter.increment = increment;
        counter.resetValue = resetValue;
        saveCounters();
        if (label !== oldLabel) {
          if (wasAutoNamed) {
            upsertHistoricCounterName(label, colorId);
          } else {
            renameHistoricCounterName(oldLabel, label, colorId);
          }
        } else if (!wasAutoNamed && colorId !== oldColor) {
          upsertHistoricCounterName(label, colorId);
        }

        if (isReset) {
          const droppedLog = addHistoryLog(counter, "Reset value", oldValue, value);
          const resetLogId = state.history[0]?.id;
          announceValue(counter);
          showToast(`${counter.label} reset to ${formatNumber(value)}`, {
            actionLabel: "Undo",
            duration: 5000,
            onAction: () => {
              counter.value = oldValue;
              // The reset never happened, so drop its history entry
              undoHistoryEntries([resetLogId], droppedLog ? [droppedLog] : []);
              saveCounters();
              renderCountersList();
              triggerAutoSortWithDebounce();
              announceValue(counter);
              showToast(`${counter.label} restored`);
            },
          });
        } else if (oldValue !== value) {
          addHistoryLog(counter, "Edited value", oldValue, value);
          showToast(`Counter saved`);
        } else {
          addHistoryLog(counter, "Edited details", oldValue, value);
          showToast(`Counter saved`);
        }
      }

      dialog.close();
      renderCountersList();
      triggerAutoSortWithDebounce();
      if (isReset) {
        playResetSound();
        // Count down once the edit sheet has mostly slid away
        if (counter) countCardsFrom({ [counter.id]: valueBefore }, { delay: 250 });
      } else {
        playSuccessSound();
      }
    });

    $("#edit-reset-val").addEventListener("input", updateResetButtonLabel);

    // Reset isn't a submit button (Enter must mean Save), so submit in reset
    // mode explicitly. requestSubmit() still runs the form's validation.
    $("#edit-btn-reset").addEventListener("click", () => {
      resetRequested = true;
      form.requestSubmit();
      // If validation blocked the submit, don't leave reset mode armed
      resetRequested = false;
    });

    // Delete counter trash bin button
    $("#edit-btn-delete").addEventListener("click", () => {
      playHaptic(ImpactStyle.Medium);
      if (state.activeCounterIdForEdit === null) {
        dialog.close();
        return;
      }

      showConfirmDialog("Delete this counter?", () => {
        const idx = state.counters.findIndex(
          (c) => c.id === state.activeCounterIdForEdit,
        );
        if (idx !== -1) {
          const counter = state.counters[idx];
          const counterId = state.activeCounterIdForEdit;
          const cardEl = $(`.counter-card[data-counter-id="${counterId}"]`);

          const completeDeletion = () => {
            const deletedIndex = state.counters.findIndex(
              (c) => c.id === counterId,
            );
            if (deletedIndex === -1) return;
            let deletedLogId = null;
            let droppedLog;
            if (counter) {
              droppedLog = addHistoryLog(
                counter,
                "Deleted counter",
                counter.value,
                counter.value,
              );
              deletedLogId = state.history[0]?.id || null;
            }
            const deletedCounter = state.counters[deletedIndex];
            state.counters.splice(deletedIndex, 1);
            saveCounters();
            renderCountersList();
            showToast(`Counter deleted`, {
              actionLabel: "Undo",
              duration: 5000,
              onAction: () => {
                // Restore at the original position
                const at = Math.min(deletedIndex, state.counters.length);
                state.counters.splice(at, 0, deletedCounter);
                // Remove the "Deleted counter" history entry — the delete never happened
                if (deletedLogId) {
                  undoHistoryEntries([deletedLogId], droppedLog ? [droppedLog] : []);
                }
                saveCounters();
                renderCountersList();
                renderHistory();
                showToast(`Counter restored`);
              },
            });
            playResetSound();
            playHaptic(ImpactStyle.Medium);
          };

          dialog.close();

          // The card tumbles out in front while the rest slide into place
          const firstPositions = cardPositions();
          if (cardEl && !prefersReducedMotion()) tumbleCardOut(cardEl);
          completeDeletion();
          flipCardsFrom(firstPositions);
        }
      });
    });
  };

  // ± buttons beside number fields: iOS's decimal keypad has no minus key, so
  // on touch screens this is the only way to type a negative number
  const setupSignToggles = () => {
    $$(".sign-toggle").forEach((btn) => {
      const input = document.getElementById(btn.dataset.signFor);
      if (!input) return;
      // Keep focus (and the keyboard) on the field
      btn.addEventListener("pointerdown", (e) => e.preventDefault());
      btn.addEventListener("click", () => {
        const value = parseFloat(input.value);
        if (!Number.isFinite(value) || value === 0) return;
        input.value = String(cleanFloat(-value));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        playHaptic(ImpactStyle.Light);
        playClickSound();
      });
    });
  };

  const setupEditValueDialog = () => {
    const dialog = $("#edit-value-dialog");
    const form = $("#edit-value-form");
    const input = $("#edit-value-input");

    if (!dialog || !form) return;

    if (input) {
      input.addEventListener("focus", () => {
        const valueAtFocus = input.value;
        setTimeout(() => {
          if (document.activeElement === input && input.value === valueAtFocus) {
            input.select();
          }
        }, 50);
      });
    }

    form.addEventListener("submit", (e) => {
      e.preventDefault();

      const newValueStr = $("#edit-value-input").value;
      if (newValueStr === "") return;
      const newValue = cleanFloat(parseFloat(newValueStr));

      const counter = state.counters.find(
        (c) => c.id === state.activeCounterIdForEdit,
      );
      if (counter) {
        const oldValue = counter.value;
        counter.value = newValue;
        saveCounters();
        addHistoryLog(counter, "Edited value", oldValue, counter.value);
        announceValue(counter);
        showToast("Value updated");
      }

      dialog.close();
      renderCountersList();
      triggerAutoSortWithDebounce();
      playSuccessSound();
    });
  };

  const pickNextCounterColor = () => {
    const usedColors = state.counters.map((c) => c.color);
    const swatches = getSwatches();
    const unusedSwatches = swatches.filter(
      (s) => !usedColors.includes(s.id),
    );
    const selectedSwatch =
      unusedSwatches.length > 0
        ? unusedSwatches[Math.floor(Math.random() * unusedSwatches.length)]
        : swatches[Math.floor(Math.random() * swatches.length)];
    return selectedSwatch.id;
  };

  // Streamlined: Add new counter directly without dialog
  const addNewCounterStreamlined = () => {
    const colorId = pickNextCounterColor();

    // Pick an unused placeholder label if possible
    const labelChoices = COUNTER_PLACEHOLDER_LABELS;
    const usedLabels = state.counters.map((c) => c.label);
    const unusedLabels = labelChoices.filter(
      (label) => !usedLabels.includes(label),
    );
    const label =
      unusedLabels.length > 0
        ? unusedLabels[Math.floor(Math.random() * unusedLabels.length)]
        : labelChoices[Math.floor(Math.random() * labelChoices.length)];

    const newCounter = {
      id: createId(),
      label,
      autoNamed: true, // still on its automatic name; the edit dialog selects it for renaming
      value: 0,
      color: colorId,
      increment: 1,
      resetValue: 0,
      isNew: true,
    };

    state.counters.push(newCounter);
    saveCounters();
    addHistoryLog(newCounter, "Added counter", 0, 0);
    showToast(`Counter "${label}" added`);
    renderCountersList();
    triggerAutoSortWithDebounce();
    playSuccessSound();
    playHaptic(ImpactStyle.Light);
  };

  const addHistoricCounters = (names) => {
    const cleanNames = names
      .map((name) => String(name ?? "").trim())
      .filter(Boolean);
    if (cleanNames.length === 0) return;

    const baseTime = Date.now();
    const added = [];
    cleanNames.forEach((label, index) => {
      const lower = label.toLowerCase();
      const existing = state.historicCounters.find(
        (entry) => entry.name.toLowerCase() === lower,
      );
      const savedColor = normalizeHistoricColor(existing?.color);
      const assignedColor =
        savedColor !== undefined ? savedColor : pickNextCounterColor();

      const newCounter = {
        id: createId(),
        label,
        value: 0,
        color: assignedColor,
        increment: 1,
        resetValue: 0,
        isNew: true,
      };
      state.counters.push(newCounter);
      addHistoryLog(newCounter, "Added counter", 0, 0);
      added.push(newCounter);

      state.historicCounters = state.historicCounters.filter(
        (entry) => entry.name.toLowerCase() !== lower,
      );
      state.historicCounters.push({
        name: label,
        lastUsed: baseTime - index,
        color: assignedColor,
      });
    });

    state.historicCounters = normalizeHistoricCounters(state.historicCounters);
    saveCounters();
    saveHistoricCounters();
    updateHistoricCountersTriggers();

    if (state.currentTab !== "counters") {
      switchTab("counters");
    }

    renderCountersList();
    triggerAutoSortWithDebounce();
    playSuccessSound();
    playHaptic(ImpactStyle.Light);
    showToast(
      added.length === 1
        ? `Counter "${added[0].label}" added`
        : `Added ${added.length} counters`,
    );
  };

  const selectedHistoricNames = new Set();

  const updateHistoricAddButton = () => {
    const addBtn = $("#historic-btn-add");
    if (!addBtn) return;
    const count = selectedHistoricNames.size;
    addBtn.disabled = count === 0;
    addBtn.textContent = count > 0 ? `Add (${count})` : "Add";
  };

  const renderHistoricCountersList = () => {
    const listEl = $("#historic-counters-list");
    if (!listEl) return;

    const activeByName = new Map();
    state.counters.forEach((c) => {
      const key = c.label.trim().toLowerCase();
      if (key && !activeByName.has(key)) activeByName.set(key, c);
    });

    // Drop any previously selected name that became active or was removed
    const validNames = new Set(
      state.historicCounters
        .filter((entry) => !activeByName.has(entry.name.toLowerCase()))
        .map((entry) => entry.name),
    );
    for (const name of [...selectedHistoricNames]) {
      if (!validNames.has(name)) selectedHistoricNames.delete(name);
    }

    listEl.innerHTML = state.historicCounters
      .map((entry) => {
        const lower = entry.name.toLowerCase();
        const activeCounter = activeByName.get(lower);
        const isActive = Boolean(activeCounter);
        const isSelected = !isActive && selectedHistoricNames.has(entry.name);
        const safeName = escapeHtml(entry.name);
        const preferredColor =
          entry.color !== undefined ? entry.color : activeCounter?.color;
        const hex =
          preferredColor !== undefined
            ? getCounterHex({ color: preferredColor })
            : null;
        const badgeStyle = hex
          ? ` style="--historic-badge-bg: ${hex}; --historic-badge-text: ${getReadableTextColor(hex)}; --historic-badge-border: transparent;"`
          : "";
        const trailingIndicator = isActive
          ? `<span class="historic-counter-badge"${badgeStyle}>Active</span>`
          : hex
            ? `<span class="historic-counter-color-dot" style="background-color: ${hex};" aria-hidden="true"></span>`
            : "";
        return `
          <button
            type="button"
            class="historic-counter-row"
            data-historic-name="${safeName}"
            aria-pressed="${isSelected ? "true" : "false"}"
            ${isActive ? 'disabled aria-disabled="true"' : ""}
          >
            <span class="historic-counter-check" aria-hidden="true">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
              </svg>
            </span>
            <span class="historic-counter-name">${safeName}</span>
            ${trailingIndicator}
          </button>
        `;
      })
      .join("");

    updateHistoricAddButton();
  };

  const openHistoricCountersDialog = () => {
    const dialog = $("#historic-counters-dialog");
    if (!dialog || state.historicCounters.length === 0) return;
    selectedHistoricNames.clear();
    renderHistoricCountersList();
    openDialog(dialog);
  };

  const setupHistoricCountersDialog = () => {
    const dialog = $("#historic-counters-dialog");
    const listEl = $("#historic-counters-list");
    const addBtn = $("#historic-btn-add");
    if (!dialog || !listEl || !addBtn) return;

    listEl.addEventListener("click", (e) => {
      const row = e.target.closest(".historic-counter-row");
      if (!row || row.disabled) return;
      const name = row.getAttribute("data-historic-name");
      if (!name) return;

      if (selectedHistoricNames.has(name)) {
        selectedHistoricNames.delete(name);
        row.setAttribute("aria-pressed", "false");
      } else {
        selectedHistoricNames.add(name);
        row.setAttribute("aria-pressed", "true");
      }
      updateHistoricAddButton();
      playHaptic(ImpactStyle.Light);
    });

    addBtn.addEventListener("click", () => {
      const orderedNames = state.historicCounters
        .filter((entry) => selectedHistoricNames.has(entry.name))
        .map((entry) => entry.name);
      if (orderedNames.length === 0) return;
      selectedHistoricNames.clear();
      dialog.close();
      addHistoricCounters(orderedNames);
    });
  };

  // Open Edit Dialog wrapper for editing counter details
  // The edit dialog's reset button names the value it resets to
  const updateResetButtonLabel = () => {
    const resetBtn = $("#edit-btn-reset");
    if (!resetBtn) return;
    const resetValue = parseFloat($("#edit-reset-val").value || "0");
    resetBtn.textContent = `Reset to ${formatNumber(Number.isFinite(resetValue) ? resetValue : 0)}`;
  };

  const openEditCounterDetails = (counterId) => {
    const counter = state.counters.find((c) => c.id === counterId);
    if (!counter) return;

    state.activeCounterIdForEdit = counterId;

    $("#edit-dialog-title").textContent = `Edit ${counter.label}`;
    $("#edit-btn-delete").style.display = "flex"; // Show trash

    // Populate form values
    $("#edit-label").value = counter.label;
    $("#edit-value-input-details").value = counter.value;
    $("#edit-increment").value = counter.increment;
    $("#edit-reset-val").value = counter.resetValue;
    updateResetButtonLabel();
    syncEditReorderControls();

    // Set palette swatch selected
    const isCustom = isCustomColor(counter.color);
    const sheetThemeHex = getCounterHex(counter);
    const swatches = getSwatches();
    $$(".palette-swatch").forEach((swatch) => {
      const colorId = swatch.getAttribute("data-color-id");
      const isSelected = isCustom
        ? colorId === "custom"
        : parseInt(colorId, 10) === counter.color;
      swatch.classList.toggle("active", isSelected);
      if (swatch.tagName === "BUTTON") {
        swatch.setAttribute("aria-pressed", isSelected ? "true" : "false");
      }
      // Preset swatches follow the active palette
      if (swatches[colorId]) {
        swatch.style.backgroundColor = swatches[colorId].hex;
        swatch.setAttribute("aria-label", swatches[colorId].name);
      }
      if (colorId === "custom") {
        // Show the counter's custom color, or start the picker at the app theme color
        const customHex = isCustom ? counter.color : getThemeHex();
        swatch.style.backgroundColor = customHex;
        const input = swatch.querySelector("input");
        if (input) input.value = customHex;
      }
    });

    const dialog = $("#edit-counter-dialog");
    if (dialog) {
      setSheetTheme(dialog, sheetThemeHex);
      openDialog(dialog);

      // Usually don't focus a field: on phones that opens the keyboard and
      // squeezes the sheet. Exception: a counter still on its automatic name is
      // almost always being renamed, so select the name and let typing replace it.
      // Select right away (not just via the deferred focus handler) so typing
      // replaces the name even if it starts immediately.
      if (counter.autoNamed) {
        const nameInput = $("#edit-label");
        nameInput.focus({ preventScroll: true });
        nameInput.select();
      }

      playClickSound();
    }
  };

  // ------------------------------------------------------------------------
  // 14. Settings Dialog Data Binder
  // ------------------------------------------------------------------------
  const syncThemeSetting = () => {
    const activeTheme = state.settings.theme || "system";
    $$("#setting-theme-group [data-theme-opt]").forEach((btn) => {
      const isActive = btn.getAttribute("data-theme-opt") === activeTheme;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-checked", isActive ? "true" : "false");
      btn.setAttribute("tabindex", isActive ? "0" : "-1");
    });
  };

  // Render the 2-column palette picker cards with live rainbow-sorted swatch previews
  const renderPaletteSetting = () => {
    const group = $("#setting-palette-group");
    if (!group) return;
    const activeKey = palettes[state.settings.palette]
      ? state.settings.palette
      : "bold";
    group.innerHTML = Object.entries(palettes)
      .map(([key, { label, colors }]) => {
        const isActive = key === activeKey;
        const sorted = sortColorsByHue(colors);
        return `
          <button
            type="button"
            class="palette-option-card${isActive ? " active" : ""}"
            role="radio"
            aria-checked="${isActive ? "true" : "false"}"
            tabindex="${isActive ? "0" : "-1"}"
            data-palette-opt="${key}"
          >
            <span class="palette-option-name">${label}</span>
            <span class="palette-preview"${isActive ? ' id="setting-palette-preview"' : ""} aria-hidden="true">${sorted
              .map((hex) => `<span style="background-color: ${hex}"></span>`)
              .join("")}</span>
          </button>
        `;
      })
      .join("");
  };

  const loadSettingsIntoDOM = () => {
    $("#setting-sound").checked = state.settings.soundEnabled;
    const hapticSetting = $("#setting-haptic");
    const hapticRow = $("#setting-row-haptic");
    if (hapticSetting) {
      if (supportsHaptics()) {
        hapticSetting.checked = state.settings.hapticsEnabled;
        if (hapticRow) hapticRow.style.display = "";
      } else if (hapticRow) {
        hapticRow.style.display = "none";
      }
    }
    const keepAwakeEl = $("#setting-keep-awake");
    if (keepAwakeEl) keepAwakeEl.checked = state.settings.keepAwake;
    syncThemeSetting();
    renderPaletteSetting();
    const quickAddInput = $("#setting-quick-add-values");
    if (quickAddInput) {
      quickAddInput.value = state.settings.quickAddValues.join(", ");
      // Clear any stale validation state from the previous visit
      quickAddInput.classList.remove("input-error");
      quickAddInput.removeAttribute("aria-invalid");
      const feedback = $("#quick-add-feedback");
      if (feedback) {
        feedback.textContent = "";
        feedback.classList.remove("settings-feedback-error");
        feedback.hidden = true;
      }
    }
    $("#setting-theme-hue").value = state.settings.themeHue;
  };

  const bindSettingsActions = () => {
    // Sound Toggle
    $("#setting-sound").addEventListener("change", (e) => {
      state.settings.soundEnabled = e.target.checked;
      saveSettings();
      playClickSound();
      playSelectionHaptic();
    });

    // Haptic Toggle
    const hapticToggle = $("#setting-haptic");
    if (hapticToggle) {
      hapticToggle.addEventListener("change", (e) => {
        state.settings.hapticsEnabled = e.target.checked;
        saveSettings();
        playClickSound();
        playHaptic(ImpactStyle.Light);
      });
    }

    // Keep Awake Toggle
    const keepAwakeToggle = $("#setting-keep-awake");
    if (keepAwakeToggle) {
      keepAwakeToggle.addEventListener("change", (e) => {
        state.settings.keepAwake = e.target.checked;
        saveSettings();
        if (state.settings.keepAwake) {
          KeepAwake.keepAwake().catch((err) =>
            log.warn("KeepAwake enable failed:", err),
          );
        } else {
          KeepAwake.allowSleep().catch((err) =>
            log.warn("KeepAwake disable failed:", err),
          );
        }
        playClickSound();
        playSelectionHaptic();
      });
    }

    // Theme Hue Slider with 15-degree haptic detents
    const hueSlider = $("#setting-theme-hue");
    if (hueSlider) {
      let lastDetent = Math.round((state.settings.themeHue ?? 205) / 15);
      hueSlider.addEventListener("input", (e) => {
        const hue = Number(e.target.value);
        applyAccentTokens(hue);
        const detent = Math.round(hue / 15);
        if (detent !== lastDetent) {
          lastDetent = detent;
          playSelectionHaptic();
        }
      });
      hueSlider.addEventListener("change", (e) => {
        state.settings.themeHue = parseInt(e.target.value, 10);
        applyAccentTokens(state.settings.themeHue);
        saveSettings();
        playClickSound();
      });
    }

    const selectPalette = (key, { focus = false } = {}) => {
      if (!palettes[key] || state.settings.palette === key) return;
      state.settings.palette = key;
      saveSettings();
      renderPaletteSetting();
      renderEditPaletteSwatches();
      renderCountersList();
      applyDicePalette();
      playPickerInstrumentPreview();
      playSelectionHaptic();
      if (focus) {
        $(`#setting-palette-group [data-palette-opt="${key}"]`)?.focus();
      }
    };

    // Palette card grid (click + radiogroup arrow keys)
    const paletteGroup = $("#setting-palette-group");
    if (paletteGroup) {
      renderPaletteSetting();
      paletteGroup.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-palette-opt]");
        if (!btn) return;
        selectPalette(btn.getAttribute("data-palette-opt"));
      });
      paletteGroup.addEventListener("keydown", (e) => {
        if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key))
          return;
        e.preventDefault();
        const keys = Object.keys(palettes);
        const cur = palettes[state.settings.palette]
          ? state.settings.palette
          : "bold";
        const idx = keys.indexOf(cur);
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
        const nextKey = keys[(idx + step + keys.length) % keys.length];
        selectPalette(nextKey, { focus: true });
      });
    }

    const selectTheme = (theme, { focus = false } = {}) => {
      if (!["system", "dark", "light"].includes(theme)) return;
      if (state.settings.theme === theme) return;
      state.settings.theme = theme;
      saveSettings();
      applyTheme(theme);
      syncThemeSetting();
      playClickSound();
      playSelectionHaptic();
      if (focus) {
        $(`#setting-theme-group [data-theme-opt="${theme}"]`)?.focus();
      }
    };

    // Theme segmented control (click + radiogroup arrow keys)
    const themeGroup = $("#setting-theme-group");
    if (themeGroup) {
      syncThemeSetting();
      themeGroup.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-theme-opt]");
        if (!btn) return;
        selectTheme(btn.getAttribute("data-theme-opt"));
      });
      themeGroup.addEventListener("keydown", (e) => {
        if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key))
          return;
        e.preventDefault();
        const opts = ["system", "dark", "light"];
        const idx = opts.indexOf(state.settings.theme || "system");
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
        const nextOpt = opts[(idx + step + opts.length) % opts.length];
        selectTheme(nextOpt, { focus: true });
      });
    }

    // Quick Add Calculator custom items
    $("#setting-quick-add-values").addEventListener("input", (e) => {
      const input = e.target;
      const feedback = $("#quick-add-feedback");
      const tokens = input.value.split(",").map((t) => t.trim());
      const nonEmpty = tokens.filter((t) => t !== "");
      // Positive integers or decimals: reject partial strings like "7abc" or "2."
      const invalid = nonEmpty.filter(
        (t) => !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(t) || parseFloat(t) <= 0,
      );

      if (invalid.length > 0) {
        // Don't apply partially-invalid input; say what's wrong instead.
        input.classList.add("input-error");
        input.setAttribute("aria-invalid", "true");
        if (feedback) {
          feedback.textContent = `Invalid values: ${invalid.join(", ")}`;
          feedback.classList.add("settings-feedback-error");
          feedback.hidden = false;
        }
        return;
      }

      input.classList.remove("input-error");
      input.removeAttribute("aria-invalid");
      if (feedback) {
        feedback.textContent = "";
        feedback.classList.remove("settings-feedback-error");
        feedback.hidden = true;
      }

      const valid = nonEmpty.map((t) => parseFloat(t));
      if (valid.length > 0) {
        state.settings.quickAddValues = valid;
        saveSettings();
        populateCalculatorQuickAdds();
      }
    });
  };

  // ------------------------------------------------------------------------
  // 15. Dialog Dismiss backdrop check bindings
  // ------------------------------------------------------------------------
  const setupDialogBackdrops = () => {
    $$("dialog").forEach((dialog) => {
      dialog.addEventListener("close", tryReleaseBackgroundViewport);

      // Keep focus in the field when a button or swatch inside a sheet is
      // tapped while typing. Otherwise mousedown blurs the field, the keyboard
      // starts closing, the sheet moves mid-tap, and iOS drops the tap.
      if (dialog.classList.contains("bottom-sheet-dialog")) {
        dialog.addEventListener("mousedown", (e) => {
          const typing = document.activeElement?.matches("input, textarea");
          const control = e.target.closest(
            "button, .palette-swatch:not(.custom-color-picker)",
          );
          if (typing && control && dialog.contains(document.activeElement)) {
            e.preventDefault();
          }
        });
      }

      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const openedAt = parseInt(dialog.dataset.openedAt || "0");
        if (Date.now() - openedAt < 300) {
          return;
        }
        const rect = dialog.getBoundingClientRect();
        const isDialogContent =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!isDialogContent) {
          event.preventDefault();
          event.stopPropagation();
          dialog.close();
        }
      });
    });
  };

  // ------------------------------------------------------------------------
  // 16. History Dialog log overlays
  // ------------------------------------------------------------------------
  const setupHistoryDialog = () => {
    const dialog = $("#history-dialog");
    const openBtn = $("#btn-open-history");

    if (!dialog || !openBtn) return;

    openBtn.addEventListener("click", () => {
      renderHistory();
      openDialog(dialog);
    });

    // Clear history logs
    $("#history-btn-clear").addEventListener("click", () => {
      if (state.history.length === 0) return;
      showConfirmDialog("Clear history?", () => {
        state.history = [];
        saveHistory();
        renderHistory();
        playResetSound();
        playHaptic(ImpactStyle.Medium);
      });
    });
  };

  // Helper: History Log Writer
  const MAX_HISTORY = 50;
  const addHistoryLog = (counter, actionLabel, oldValue, newValue) => {
    let progressionVal;
    if (typeof oldValue === "string" && newValue === undefined) {
      progressionVal = oldValue;
    } else if (
      actionLabel === "Added counter" ||
      actionLabel === "Deleted counter" ||
      actionLabel === "Reset counter"
    ) {
      // For added/deleted/reset, showing the exact previous values isn't always useful, but let's at least hide 0 -> 0
      if (oldValue === newValue) {
        progressionVal = "";
      } else {
        progressionVal = `${formatNumber(oldValue)} → ${formatNumber(
          newValue,
        )}`;
      }
    } else {
      progressionVal = `${formatNumber(oldValue)} → ${formatNumber(newValue)}`;
    }

    const log = {
      id: createId(),
      counterLabel: counter.label || counter.name || "Unknown",
      color: counter.color,
      actionLabel: actionLabel,
      progression: progressionVal,
      timestamp: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    };
    state.history.unshift(log);

    // Capacity ceiling. Return the entry it pushes out, so an undo can bring it back.
    const dropped =
      state.history.length > MAX_HISTORY ? state.history.pop() : undefined;

    saveHistory();
    return dropped;
  };

  // Take back the history entries of an undone action, and bring back the
  // older entries they pushed past the limit, given in the order they were
  // dropped. Each drop was the oldest left, so the first dropped goes last.
  const undoHistoryEntries = (ids, dropped = []) => {
    const remove = new Set(ids);
    state.history = [
      ...state.history.filter((h) => !remove.has(h.id)),
      ...[...dropped].reverse(),
    ].slice(0, MAX_HISTORY);
    saveHistory();
  };

  // ------------------------------------------------------------------------
  // 17. Event Delegation & Interactions
  // ------------------------------------------------------------------------
  const bindDOMEvents = () => {
    // Drop focus globally for pointer clicks to make the UI feel like a native app.
    // This prevents dialogs from restoring focus to tapped buttons and removes false-positive focus rings.
    // Keyboard a11y remains untouched because Enter/Space clicks have e.detail === 0.
    document.addEventListener(
      "click",
      (e) => {
        if (e.detail > 0 && document.activeElement instanceof HTMLElement) {
          if (
            !["INPUT", "TEXTAREA", "SELECT"].includes(
              document.activeElement.tagName,
            )
          ) {
            document.activeElement.blur();
          }
        }
      },
      true,
    );
    let valuePressTimer = null;
    let valuePressActive = false;
    let valuePressMoved = false;
    let valuePressStartX = 0;
    let valuePressStartY = 0;
    let valuePressCounterId = null;

    // Prevent long press context menu globally except on text inputs to feel like a native app
    window.addEventListener("contextmenu", (e) => {
      const tagName = e.target.tagName;
      if (
        tagName !== "INPUT" &&
        tagName !== "TEXTAREA" &&
        !e.target.isContentEditable
      ) {
        e.preventDefault();
      }
    });

    // Bottom Nav clicks and WAI-ARIA tablist keyboard navigation
    $$("[data-tab-btn]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.getAttribute("data-tab-btn");
        if (tab === state.currentTab) return;
        switchTab(tab);
      });
    });

    $(".app-nav")?.addEventListener("keydown", (e) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
      const idx = TABS.indexOf(state.currentTab);
      if (idx === -1) return;
      e.preventDefault();
      let nextIdx = idx;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
      else if (e.key === "ArrowLeft")
        nextIdx = (idx - 1 + TABS.length) % TABS.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = TABS.length - 1;
      const nextTab = TABS[nextIdx];
      switchTab(nextTab);
      $(`[data-tab-btn="${nextTab}"]`)?.focus();
    });

    // Native scroll observer for Swipe detection & real-time header/nav synchronization
    const tabsSlider = $("#tabs-slider");
    if (tabsSlider) {
      let scrollRaf = null;

      const syncTabFromScroll = () => {
        const width = tabsSlider.clientWidth;
        if (!width) return;
        syncHeaderScrollProgress(tabsSlider);
        const index = Math.round(tabsSlider.scrollLeft / width);
        const currentVisibleTab = TABS[Math.min(Math.max(index, 0), TABS.length - 1)];

        if (isProgrammaticTabScroll) {
          if (currentVisibleTab === state.currentTab) {
            isProgrammaticTabScroll = false;
            if (programmaticTabTimeout) {
              clearTimeout(programmaticTabTimeout);
              programmaticTabTimeout = null;
            }
          }
          return;
        }

        if (currentVisibleTab && state.currentTab !== currentVisibleTab) {
          updateTabUI(currentVisibleTab);
        }
      };

      // Reset programmatic flag if user starts interacting directly
      tabsSlider.addEventListener("pointerdown", () => {
        isProgrammaticTabScroll = false;
        if (programmaticTabTimeout) {
          clearTimeout(programmaticTabTimeout);
          programmaticTabTimeout = null;
        }
      }, { passive: true });

      // Support native scroll snap events if available (Chrome 129+)
      if ("onscrollsnapchange" in HTMLElement.prototype) {
        tabsSlider.addEventListener("scrollsnapchange", (e) => {
          if (isProgrammaticTabScroll) return;
          const target = e.snapTargetInline;
          if (target && target.id) {
            const tabId = target.id.replace("tab-", "");
            if (TABS.includes(tabId) && state.currentTab !== tabId) {
              updateTabUI(tabId);
            }
          }
        });
      }

      // Real-time synchronization during scroll / swipe
      tabsSlider.addEventListener("scroll", () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = null;
          syncTabFromScroll();
        });
      }, { passive: true });

      // Final synchronization on scrollend
      tabsSlider.addEventListener("scrollend", () => {
        isProgrammaticTabScroll = false;
        if (programmaticTabTimeout) {
          clearTimeout(programmaticTabTimeout);
          programmaticTabTimeout = null;
        }
        syncTabFromScroll();
      });
    }

    // Header buttons
    $("#btn-add-counter").addEventListener("click", () => {
      addNewCounterStreamlined();
    });

    const emptyPlaceholder = $("#btn-empty-placeholder-icon");
    if (emptyPlaceholder) {
      emptyPlaceholder.addEventListener("click", () => {
        const wasEmpty = state.counters.length === 0;
        addNewCounterStreamlined();
        if (wasEmpty && !prefersReducedMotion()) {
          const headerAddBtn = $("#btn-add-counter");
          if (headerAddBtn) {
            headerAddBtn.classList.remove("handoff-pulse");
            void headerAddBtn.offsetWidth;
            headerAddBtn.classList.add("handoff-pulse");
            headerAddBtn.addEventListener(
              "animationend",
              () => headerAddBtn.classList.remove("handoff-pulse"),
              { once: true },
            );
          }
        }
      });
    }

    const emptyAddHistoric = $("#btn-empty-add-historic");
    if (emptyAddHistoric) {
      emptyAddHistoric.addEventListener("click", () => {
        openHistoricCountersDialog();
      });
    }

    const listWrapper = $("#counters-list-wrapper");
    if (listWrapper) {
      listWrapper.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        const valueBody = e.target.closest(".card-value-body");
        if (!valueBody) return;

        const card = valueBody.closest(".counter-card");
        if (!card) return;

        valuePressCounterId = card.getAttribute("data-counter-id");
        valuePressActive = true;
        valuePressMoved = false;
        valuePressStartX = e.clientX;
        valuePressStartY = e.clientY;

        valuePressTimer = setTimeout(() => {
          if (valuePressActive && !valuePressMoved) {
            valuePressActive = false;
            const counter = state.counters.find(
              (c) => c.id === valuePressCounterId,
            );
            if (counter) {
              state.activeCounterIdForEdit = valuePressCounterId;
              const titleEl = $("#edit-value-title");
              if (titleEl) {
                titleEl.textContent = `Edit ${counter.label} value`;
              }
              const valueInput = $("#edit-value-input");
              if (valueInput) {
                valueInput.value = counter.value;
              }
              const dialog = $("#edit-value-dialog");
              if (dialog) {
                const hexColor = getCounterHex(counter);
                setSheetTheme(dialog, hexColor);
                setTimeout(() => {
                  openDialog(dialog);
                  if (valueInput) {
                    valueInput.focus({ preventScroll: true });
                    valueInput.select();
                  }
                }, 50);
                playClickSound();
                playHaptic(ImpactStyle.Medium);
              }
            }
          }
        }, 500);
      });

      listWrapper.addEventListener("pointermove", (e) => {
        if (!valuePressActive) return;
        const dist = Math.hypot(
          e.clientX - valuePressStartX,
          e.clientY - valuePressStartY,
        );
        if (dist > 10) {
          valuePressMoved = true;
          if (valuePressTimer) {
            clearTimeout(valuePressTimer);
            valuePressTimer = null;
          }
        }
      });

      listWrapper.addEventListener("pointerup", (e) => {
        // Only handle releases originating from an active value-body press to prevent
        // interfering with card reordering drags or other container gestures.
        if (!valuePressActive) return;

        valuePressActive = false;
        if (valuePressTimer) {
          clearTimeout(valuePressTimer);
          valuePressTimer = null;
        }

        const valueBody = e.target.closest(".card-value-body");
        if (valueBody) {
          e.preventDefault();
        }

        if (!valuePressMoved) {
          openCalculator(valuePressCounterId);
        }
      });

      listWrapper.addEventListener("pointercancel", () => {
        valuePressActive = false;
        if (valuePressTimer) {
          clearTimeout(valuePressTimer);
          valuePressTimer = null;
        }
      });
    }

    // Counters List Delegated clicks (optimizing performance & garbage collection)
    $("#counters-list-wrapper").addEventListener("click", (e) => {
      const card = e.target.closest(".counter-card");
      if (!card) return;

      const counterId = card.getAttribute("data-counter-id");
      const counter = state.counters.find((c) => c.id === counterId);
      if (!counter) return;

      // 1. Direct edge +/- zones step by the counter's increment
      const zone = e.target.closest(".card-direct-zone");
      if (zone) {
        const isPlus = zone.classList.contains("card-direct-zone-plus");
        zone.classList.add("zone-active-flash");
        setTimeout(() => zone.classList.remove("zone-active-flash"), 300);

        const oldValue = counter.value;
        const step = counter.increment || 1;
        counter.value = cleanFloat(counter.value + (isPlus ? step : -step));
        announceValue(counter);
        saveCounters();
        addHistoryLog(
          counter,
          `${isPlus ? "+" : "−"}${formatNumber(step)}`,
          oldValue,
          counter.value,
        );

        renderCountersList();
        triggerAutoSortWithDebounce();
        playHaptic(ImpactStyle.Light);
        if (isPlus) playClickSound(650, 350, 0.06, 0.05);
        else playClickSound(450, 200, 0.06, 0.05);
        return;
      }

      // 3. Tapping the header opens the edit dialog (rename, reset, color, ...).
      // Clicks right after a long press are swallowed by the capture-phase
      // listener in setupCardDragDrop before they get here.
      if (e.target.closest(".card-header")) {
        openEditCounterDetails(counterId);
      }
    });

    // Handle Keyboard A11y on cards
    $("#counters-list-wrapper").addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        const card = e.target.closest(".counter-card");
        if (!card) return;

        const valueBody = e.target.closest(".card-value-body");
        if (valueBody) {
          e.preventDefault();
          openCalculator(card.getAttribute("data-counter-id"), {
            byKeyboard: true,
          });
          return;
        }

        if (e.target.closest(".card-header")) {
          e.preventDefault();
          openEditCounterDetails(card.getAttribute("data-counter-id"));
          return;
        }

        const directZone = e.target.closest(".card-direct-zone");
        if (directZone) {
          e.preventDefault();
          directZone.click(); // Handled by click listener
          return;
        }
      }
    });

    // Close Dialog triggers
    $$('dialog [command="close"]').forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault(); // Prevent double-close warning in modern browsers
        const dialog = btn.closest("dialog");
        if (dialog && dialog.open) {
          dialog.close();
        }
      });
    });

    // Listen to OS Dark Theme adjustments live
    window
      .matchMedia("(prefers-color-scheme: dark)")
      .addEventListener("change", () => {
        if (state.settings.theme === "system") applyTheme("system");
      });
  };

  // ------------------------------------------------------------------------
  // 18. Placeholders Interactive Actions (Extra Premium Polish!)
  // ------------------------------------------------------------------------
  const setupPlaceholdersInteractions = () => {
    // 1. Redesigned Interactive 3D Dice Roller
    const diceTray = $("#dice-tray");
    const diceResultCard = $("#dice-result-card");
    const diceResultTotal = $("#dice-result-total");
    const dicePoolNotation = $("#dice-pool-notation");
    const diceArena = $("#dice-arena");
    const diceEmptyHint = $("#dice-empty-hint");
    const diceModeGroup = $("#dice-mode-group");
    const btnRollAction = $("#btn-roll-action");
    const btnDiceClear = $("#btn-dice-clear");

    const MAX_DICE = 20;
    const VALID_DICE_MODES = ["exact", "best", "worst"];

    applyDicePalette();

    // Ensure persisted diceMode is valid
    if (!VALID_DICE_MODES.includes(state.settings.diceMode)) {
      state.settings.diceMode = "exact";
    }

    // In-memory session pool: each die holds rollA and (in best/worst mode) rollB
    let nextDieId = 1;
    let dicePool = [];
    let isRolling = false;

    const rollOne = (sides) => Math.floor(Math.random() * sides) + 1;

    const getCountTier = (count) => {
      if (count <= 3) return "lg";
      if (count <= 6) return "md";
      if (count <= 12) return "sm";
      return "xs";
    };

    const formatFaceValue = (sides, value) => {
      if (value == null) return sides === 2 ? "H/T" : `d${sides}`;
      if (sides === 2) return value === 2 ? "H/2" : "T/1";
      return String(value);
    };

    const formatPoolNotation = (pool) => {
      const counts = new Map();
      pool.forEach((d) => {
        counts.set(d.sides, (counts.get(d.sides) || 0) + 1);
      });
      return DICE_CATALOG.filter((c) => counts.has(c.sides))
        .map((c) => `${counts.get(c.sides)}d${c.sides}`)
        .join(" + ");
    };

    // Minimalist flat geometric silhouettes for each of the 8 die types
    const DIE_FLAT_SHAPES = {
      2: {
        shape: `<circle cx="32" cy="32" r="24" class="die-facet-base" />`,
        textY: 32,
      },
      4: {
        shape: `<polygon points="32,7 57,53 7,53" class="die-facet-base" />`,
        textY: 40,
      },
      6: {
        shape: `<rect x="9" y="9" width="46" height="46" rx="10" class="die-facet-base" />`,
        textY: 32.5,
      },
      8: {
        shape: `<polygon points="32,5 56,32 32,59 8,32" class="die-facet-base" />`,
        textY: 32.5,
      },
      10: {
        shape: `<polygon points="32,5 56,28 50,44 32,59 14,44 8,28" class="die-facet-base" />`,
        textY: 32,
      },
      12: {
        shape: `<polygon points="32,6 54,18 57,41 42,57 22,57 7,41 10,18" class="die-facet-base" />`,
        textY: 33,
      },
      20: {
        shape: `<polygon points="32,5 56,19 56,45 32,59 8,45 8,19" class="die-facet-base" />`,
        textY: 35,
      },
      100: {
        shape: `<polygon points="32,5 48,10 58,23 58,41 48,54 32,59 16,54 6,41 6,23 16,10" class="die-facet-base" />`,
        textY: 32.5,
      },
    };

    const createDieSvg = (sides, faceLabel) => {
      const textLen = String(faceLabel).length;
      const fontSize =
        textLen >= 4 ? 14 : textLen === 3 ? 16 : textLen === 2 ? 19 : 22;
      const geom = DIE_FLAT_SHAPES[sides] || DIE_FLAT_SHAPES[6];
      return `<svg class="die-svg" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${geom.shape}<text x="32" y="${geom.textY}" font-size="${fontSize}" class="die-face-text">${faceLabel}</text></svg>`;
    };

    const getPoolSummary = () => {
      const mode = state.settings.diceMode || "exact";
      const sumA = dicePool.reduce((acc, d) => acc + d.rollA, 0);
      if (mode === "exact") {
        return {
          mode,
          isDual: false,
          sumA,
          sumB: null,
          aWins: true,
          winningSum: sumA,
          discardedSum: null,
          winningRolls: dicePool.map((d) => d.rollA),
        };
      }
      const sumB = dicePool.reduce((acc, d) => acc + (d.rollB ?? d.rollA), 0);
      const aWins = mode === "best" ? sumA >= sumB : sumA <= sumB;
      return {
        mode,
        isDual: true,
        sumA,
        sumB,
        aWins,
        winningSum: aWins ? sumA : sumB,
        discardedSum: aWins ? sumB : sumA,
        winningRolls: dicePool.map((d) => (aWins ? d.rollA : (d.rollB ?? d.rollA))),
      };
    };

    const syncModeButtons = () => {
      if (!diceModeGroup) return;
      const mode = state.settings.diceMode || "exact";
      diceModeGroup.querySelectorAll(".dice-mode-btn").forEach((btn) => {
        const isActive = btn.dataset.diceMode === mode;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-checked", isActive ? "true" : "false");
        btn.tabIndex = isActive ? 0 : -1;
      });
    };

    const syncControls = () => {
      const hasDice = dicePool.length > 0;
      const atCap = dicePool.length >= MAX_DICE;

      if (diceTray) {
        diceTray.querySelectorAll(".dice-tray-btn").forEach((btn) => {
          btn.disabled = atCap || isRolling;
        });
      }

      if (btnRollAction) {
        btnRollAction.disabled = !hasDice || isRolling;
      }

      if (btnDiceClear) {
        btnDiceClear.disabled = !hasDice || isRolling;
      }

      if (dicePoolNotation) {
        dicePoolNotation.textContent = hasDice
          ? formatPoolNotation(dicePool)
          : "";
      }
    };

    const buildRollSetElement = ({
      setKey,
      label,
      sum,
      values,
      statusClass,
      animateIds,
      showHeader,
    }) => {
      const wrapper = document.createElement("div");
      wrapper.className = `dice-roll-set${statusClass ? ` ${statusClass}` : ""}`;
      wrapper.dataset.rollSet = setKey;

      if (showHeader) {
        const header = document.createElement("div");
        header.className = "dice-roll-set-header";
        header.innerHTML = `
          <span class="dice-roll-set-label">${label}</span>
          <span class="dice-roll-set-sum">${sum}</span>
        `;
        wrapper.appendChild(header);
      }

      const area = document.createElement("div");
      area.className = "dice-area";
      area.dataset.countTier = getCountTier(dicePool.length);

      dicePool.forEach((die, idx) => {
        const val = values[idx];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "die-chip";
        if (animateIds && animateIds.has(die.id)) {
          btn.classList.add("is-tumbling");
        }
        btn.dataset.dieId = String(die.id);
        btn.dataset.sides = String(die.sides);
        const face = formatFaceValue(die.sides, val);
        btn.setAttribute(
          "aria-label",
          `${die.sides === 2 ? `Coin rolled ${face}` : `d${die.sides} rolled ${face}`}, tap to remove`,
        );
        btn.innerHTML = createDieSvg(die.sides, face);
        area.appendChild(btn);
      });

      wrapper.appendChild(area);
      return wrapper;
    };

    const renderArena = ({
      animateIdsA = null,
      animateIdsB = null,
      popTotal = false,
    } = {}) => {
      if (!diceArena || !diceResultTotal || !diceResultCard) return;

      // Clear previous roll sets while preserving the empty hint element
      diceArena.querySelectorAll(".dice-roll-set").forEach((el) => el.remove());

      if (dicePool.length === 0) {
        diceArena.classList.remove("is-dual");
        if (diceEmptyHint) diceEmptyHint.hidden = false;
        diceResultTotal.textContent = "—";
        diceResultTotal.classList.remove("animate-pop");
        diceResultCard.classList.remove("rolled");
        return;
      }

      if (diceEmptyHint) diceEmptyHint.hidden = true;

      const summary = getPoolSummary();
      diceArena.classList.toggle("is-dual", summary.isDual);

      if (!summary.isDual) {
        diceArena.appendChild(
          buildRollSetElement({
            setKey: "A",
            label: "Roll 1",
            sum: summary.sumA,
            values: dicePool.map((d) => d.rollA),
            statusClass: "is-selected",
            animateIds: animateIdsA,
            showHeader: false,
          }),
        );
      } else {
        diceArena.appendChild(
          buildRollSetElement({
            setKey: "A",
            label: "Roll 1",
            sum: summary.sumA,
            values: dicePool.map((d) => d.rollA),
            statusClass: summary.aWins ? "is-selected" : "is-discarded",
            animateIds: animateIdsA,
            showHeader: true,
          }),
        );
        diceArena.appendChild(
          buildRollSetElement({
            setKey: "B",
            label: "Roll 2",
            sum: summary.sumB,
            values: dicePool.map((d) => d.rollB ?? d.rollA),
            statusClass: summary.aWins ? "is-discarded" : "is-selected",
            animateIds: animateIdsB,
            showHeader: true,
          }),
        );
      }

      diceResultTotal.textContent = String(summary.winningSum);
      diceResultCard.classList.add("rolled");
      if (popTotal) {
        diceResultTotal.classList.remove("animate-pop");
        void diceResultTotal.offsetWidth;
        diceResultTotal.classList.add("animate-pop");
      }
    };

    const logCurrentRoll = (actionPrefix = "Rolled") => {
      if (dicePool.length === 0) return;
      const summary = getPoolSummary();
      const notation = formatPoolNotation(dicePool);
      const modeSuffix =
        summary.mode === "best"
          ? " (best of two)"
          : summary.mode === "worst"
            ? " (worst of two)"
            : "";

      announce(`${actionPrefix} ${notation}${modeSuffix}: ${summary.winningSum}`);

      let progressionText = `Result: ${summary.winningSum}`;
      if (summary.winningRolls.length > 1 && summary.winningRolls.length <= 5) {
        progressionText += ` (${summary.winningRolls.join(" + ")})`;
      }
      if (summary.discardedSum != null) {
        progressionText += ` · vs ${summary.discardedSum}`;
      }
      addHistoryLog(
        { name: "Dice roll", color: "system" },
        `${actionPrefix} ${notation}${modeSuffix}`,
        progressionText,
      );
    };

    // Populate Top 3D Dice Tray — tapping any die immediately rolls it into the arena
    if (diceTray) {
      diceTray.innerHTML = DICE_CATALOG.map(
        (die) => `
          <button
            type="button"
            class="dice-tray-btn"
            data-sides="${die.sides}"
            aria-label="Roll ${die.name}"
          >
            <span class="die-svg-wrap">${createDieSvg(die.sides, formatFaceValue(die.sides, null))}</span>
            <span class="dice-tray-label">${die.label}</span>
          </button>
        `,
      ).join("");

      diceTray.addEventListener("click", (e) => {
        const btn = e.target.closest(".dice-tray-btn");
        if (!btn || isRolling || dicePool.length >= MAX_DICE) return;

        const sides = parseInt(btn.dataset.sides, 10) || 6;
        const mode = state.settings.diceMode || "exact";
        const newDie = {
          id: nextDieId++,
          sides,
          rollA: rollOne(sides),
          rollB: mode === "exact" ? null : rollOne(sides),
        };
        dicePool.push(newDie);

        const newIds = new Set([newDie.id]);
        playDiceSound();
        playHaptic(ImpactStyle.Medium);
        renderArena({
          animateIdsA: newIds,
          animateIdsB: mode === "exact" ? null : newIds,
          popTotal: true,
        });
        syncControls();
        logCurrentRoll("Rolled");
      });
    }

    // Tap any die in the arena to remove it from the pool and recalculate
    if (diceArena) {
      diceArena.addEventListener("click", (e) => {
        const chip = e.target.closest(".die-chip");
        if (!chip || isRolling) return;
        const id = parseInt(chip.dataset.dieId, 10);
        dicePool = dicePool.filter((d) => d.id !== id);
        playHaptic(ImpactStyle.Light);
        playClickSound(520, 420, 0.05, 0.04);
        renderArena();
        syncControls();
      });
    }

    // Roll Mode Segmented Control (Exact / Best of two / Worst of two)
    if (diceModeGroup) {
      const setDiceMode = (mode, { focus = false } = {}) => {
        if (!VALID_DICE_MODES.includes(mode)) return;
        const prevMode = state.settings.diceMode || "exact";
        if (prevMode === mode) return;

        let animateIdsB = null;
        if (dicePool.length > 0) {
          if (mode === "exact") {
            // Keep the currently selected winning set when collapsing back to exact
            const summary = getPoolSummary();
            dicePool = dicePool.map((d) => ({
              id: d.id,
              sides: d.sides,
              rollA: summary.aWins ? d.rollA : (d.rollB ?? d.rollA),
              rollB: null,
            }));
          } else if (prevMode === "exact") {
            // Roll companion second set immediately so both rolls are visible
            dicePool = dicePool.map((d) => ({
              ...d,
              rollB: rollOne(d.sides),
            }));
            animateIdsB = new Set(dicePool.map((d) => d.id));
            playDiceSound();
          }
        }

        state.settings.diceMode = mode;
        saveSettings();
        syncModeButtons();
        renderArena({ animateIdsB, popTotal: dicePool.length > 0 });
        syncControls();
        playHaptic(ImpactStyle.Light);
        playClickSound(620, 520, 0.05, 0.04);
        if (focus) {
          diceModeGroup
            .querySelector(`.dice-mode-btn[data-dice-mode="${mode}"]`)
            ?.focus();
        }
      };

      diceModeGroup.addEventListener("click", (e) => {
        const btn = e.target.closest(".dice-mode-btn");
        if (!btn) return;
        setDiceMode(btn.dataset.diceMode);
      });

      diceModeGroup.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const curIdx = VALID_DICE_MODES.indexOf(
          state.settings.diceMode || "exact",
        );
        const delta = e.key === "ArrowRight" ? 1 : -1;
        const nextIdx =
          (curIdx + delta + VALID_DICE_MODES.length) % VALID_DICE_MODES.length;
        setDiceMode(VALID_DICE_MODES[nextIdx], { focus: true });
      });
    }

    // Reroll all dice currently in the arena
    if (btnRollAction) {
      btnRollAction.addEventListener("click", () => {
        if (isRolling || dicePool.length === 0) return;

        isRolling = true;
        playHaptic(ImpactStyle.Light);
        playDiceSound();
        syncControls();

        const prefersReduced = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        const delayMs = prefersReduced ? 0 : 240;

        setTimeout(() => {
          const mode = state.settings.diceMode || "exact";
          dicePool = dicePool.map((d) => ({
            ...d,
            rollA: rollOne(d.sides),
            rollB: mode === "exact" ? null : rollOne(d.sides),
          }));
          const allIds = new Set(dicePool.map((d) => d.id));
          isRolling = false;

          renderArena({
            animateIdsA: allIds,
            animateIdsB: mode === "exact" ? null : allIds,
            popTotal: true,
          });
          syncControls();
          logCurrentRoll("Rerolled");

          playClickSound(600, 800, 0.08, 0.05);
          playHaptic(ImpactStyle.Medium);
        }, delayMs);
      });
    }

    // Clear all dice from the arena
    if (btnDiceClear) {
      btnDiceClear.addEventListener("click", () => {
        if (isRolling || dicePool.length === 0) return;
        dicePool = [];
        playHaptic(ImpactStyle.Light);
        playClickSound(460, 360, 0.06, 0.04);
        renderArena();
        syncControls();
      });
    }

    // Initial render
    syncModeButtons();
    renderArena();
    syncControls();

    // 2. Stopwatch & Countdown Timer
    const swStart = $("#btn-timer-placeholder-start");
    const swReset = $("#btn-timer-placeholder-reset");
    const swDisplay = $("#placeholder-stopwatch-display");
    const incButtons = $$(".timer-inc-btn");
    const timerShakeIcon = $("#timer-shake-icon");

    let timerInterval = null;
    let timerStartTime = 0;
    let stopwatchElapsedMs = 0;
    let countdownRemainingMs = 0;
    let timerRunning = false;
    let timerMode = "stopwatch"; // "stopwatch" or "countdown"
    let timerLastBeepSecond = 0;

    const updateTimerDisplay = () => {
      let totalMs;
      if (timerMode === "stopwatch") {
        totalMs =
          stopwatchElapsedMs + (timerRunning ? Date.now() - timerStartTime : 0);
      } else {
        totalMs =
          countdownRemainingMs -
          (timerRunning ? Date.now() - timerStartTime : 0);
        if (totalMs <= 0) {
          totalMs = 0;
          if (timerRunning) {
            timerRunning = false;
            clearInterval(timerInterval);
            swStart.textContent = "Start";
            swStart.classList.remove("danger-btn-outline");
            timerMode = "stopwatch";
            stopwatchElapsedMs = 0;
            countdownRemainingMs = 0;
            timerLastBeepSecond = 0;
            if (timerShakeIcon) {
              timerShakeIcon.classList.remove("active");
              void timerShakeIcon.offsetWidth; // trigger reflow
              timerShakeIcon.classList.add("active");
              setTimeout(() => {
                timerShakeIcon.classList.remove("active");
              }, 400);
            }
            playTimerFinish();
            playHaptic(ImpactStyle.Medium);
            setTimeout(() => {
              playHaptic(ImpactStyle.Medium);
            }, 200);
          }
        } else if (timerRunning) {
          const currentSecond = Math.ceil(totalMs / 1000);
          if (currentSecond <= 3 && currentSecond > 0 && currentSecond !== timerLastBeepSecond) {
            timerLastBeepSecond = currentSecond;
            playTimerBeep();
            playHaptic(ImpactStyle.Light);
          }
        }
      }

      const minutes = Math.floor(totalMs / 60000);
      const seconds = Math.floor((totalMs % 60000) / 1000);
      const ms = Math.floor((totalMs % 1000) / 100);

      const mm = String(minutes).padStart(2, "0");
      const ss = String(seconds).padStart(2, "0");

      if (swDisplay) {
        swDisplay.textContent = `${mm}:${ss}.${ms}`;
        // Blue border while it holds a time, like a fresh dice result
        swDisplay
          .closest(".placeholder-timer-visual")
          ?.classList.toggle("has-time", totalMs > 0);
      }

      // Disabled / visually dimmed if timer is at 0
      if (swReset) {
        swReset.disabled = totalMs === 0;
      }
    };

    // Initialize reset button state
    if (swReset) {
      swReset.disabled = true;
    }

    if (swStart && swReset) {
      swStart.addEventListener("click", () => {
        let currentDisplayMs;
        if (timerMode === "stopwatch") {
          currentDisplayMs =
            stopwatchElapsedMs +
            (timerRunning ? Date.now() - timerStartTime : 0);
        } else {
          currentDisplayMs =
            countdownRemainingMs -
            (timerRunning ? Date.now() - timerStartTime : 0);
        }

        if (currentDisplayMs <= 0 && timerMode === "countdown") {
          // If we completed a countdown and start again at 0, reset to stopwatch mode
          timerMode = "stopwatch";
          stopwatchElapsedMs = 0;
          countdownRemainingMs = 0;
        }

        if (!timerRunning) {
          // Play/Start
          playHaptic(ImpactStyle.Medium);
          timerRunning = true;
          timerStartTime = Date.now();
          swStart.textContent = "Pause";
          swStart.classList.add("danger-btn-outline");

          timerInterval = setInterval(updateTimerDisplay, 30);
          playClickSound(650, 450, 0.05, 0.03);
        } else {
          // Pause
          playHaptic(ImpactStyle.Medium);
          timerRunning = false;
          const delta = Date.now() - timerStartTime;
          if (timerMode === "stopwatch") {
            stopwatchElapsedMs += delta;
          } else {
            countdownRemainingMs -= delta;
            if (countdownRemainingMs < 0) countdownRemainingMs = 0;
          }
          swStart.textContent = "Start";
          swStart.classList.remove("danger-btn-outline");

          clearInterval(timerInterval);
          playClickSound(450, 350, 0.05, 0.03);
        }
        updateTimerDisplay();
      });

      swReset.addEventListener("click", () => {
        playHaptic(ImpactStyle.Medium);
        timerRunning = false;
        stopwatchElapsedMs = 0;
        countdownRemainingMs = 0;
        timerLastBeepSecond = 0;
        timerMode = "stopwatch";
        swStart.textContent = "Start";
        swStart.classList.remove("danger-btn-outline");

        clearInterval(timerInterval);
        updateTimerDisplay();
        playResetSound();
      });
    }

    // Bind increment buttons click
    incButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        playHaptic(ImpactStyle.Light);
        const secs = parseInt(btn.getAttribute("data-secs")) || 10;
        const addMs = secs * 1000;

        if (timerMode === "stopwatch") {
          const currentDisplayMs =
            stopwatchElapsedMs +
            (timerRunning ? Date.now() - timerStartTime : 0);
          timerMode = "countdown";
          countdownRemainingMs = currentDisplayMs + addMs;
          stopwatchElapsedMs = 0;
          // Elapsed time is now folded into countdownRemainingMs; restart the
          // clock so it isn't subtracted a second time while running
          if (timerRunning) timerStartTime = Date.now();
        } else {
          countdownRemainingMs += addMs;
        }

        playClickSound(600, 500, 0.05, 0.03);
        if (timerShakeIcon) {
          timerShakeIcon.classList.remove("pop");
          void timerShakeIcon.offsetWidth;
          timerShakeIcon.classList.add("pop");
          setTimeout(() => {
            timerShakeIcon.classList.remove("pop");
          }, 250);
        }
        updateTimerDisplay();
      });
    });
  };

  // ------------------------------------------------------------------------
  // 18b. Sheet Swipe/Drag to Dismiss Logic (velocity flick + rubber-banding)
  // ------------------------------------------------------------------------
  const setupBottomSheetDragging = () => {
    $$(".bottom-sheet-dialog").forEach((dialog) => {
      const header = dialog.querySelector(".bottom-sheet-header");
      const body = dialog.querySelector(".bottom-sheet-body");
      if (!header) return;

      let startX = 0;
      let startY = 0;
      let currentY = 0;
      let lastY = 0;
      let lastTime = 0;
      let velocityY = 0;
      let isDragging = false;
      let captureEl = null;
      let bodyPullCandidate = false;
      let activePointerId = null;

      const dismissSheet = () => {
        if (prefersReducedMotion()) {
          // Keep the released offset while fading out so it doesn't snap up first
          dialog.addEventListener(
            "close",
            () => {
              setTimeout(() => {
                if (!dialog.open) dialog.style.transform = "";
              }, 160);
            },
            { once: true },
          );
        } else {
          dialog.style.transform = "";
        }
        dialog.close();
        playClickSound(450, 350, 0.05, 0.03); // light close sound
      };

      const applySheetOffset = (deltaY, now) => {
        if (lastTime > 0) {
          const dt = Math.max(1, now - lastTime);
          const instVel = (deltaY - (lastY - startY)) / dt;
          velocityY = velocityY * 0.4 + instVel * 0.6;
        }
        lastY = startY + deltaY;
        lastTime = now;

        if (deltaY > 0) {
          currentY = deltaY;
          dialog.style.transform = `translate(-50%, ${deltaY}px)`;
        } else if (deltaY < 0 && !prefersReducedMotion()) {
          // Damped upward rubber-band resistance so sheets feel physically weighted
          const damped = -Math.min(18, Math.pow(-deltaY, 0.7) * 1.4);
          currentY = damped;
          dialog.style.transform = `translate(-50%, ${damped.toFixed(1)}px)`;
        } else {
          currentY = 0;
          dialog.style.transform = "";
        }
      };

      const endDragging = (e) => {
        bodyPullCandidate = false;
        if (!isDragging) return;
        isDragging = false;
        dialog.classList.remove("dragging");

        if (captureEl && e && e.pointerId !== undefined) {
          try {
            captureEl.releasePointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
        }
        captureEl = null;
        activePointerId = null;

        // Dismiss if pulled past 100px OR flicked briskly downward
        if (currentY > 100 || (currentY > 28 && velocityY > 0.55)) {
          dismissSheet();
        } else {
          // Snap back smoothly
          dialog.style.transform = "";
        }
        currentY = 0;
        velocityY = 0;
      };

      header.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        if (e.target.closest("button, input, select, textarea, a")) return;

        startX = e.clientX;
        startY = e.clientY;
        lastY = e.clientY;
        lastTime = e.timeStamp || performance.now();
        velocityY = 0;
        isDragging = true;
        captureEl = header;
        activePointerId = e.pointerId;
        dialog.classList.add("dragging");
        try {
          header.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      });

      header.addEventListener("pointermove", (e) => {
        if (!isDragging || captureEl !== header) return;
        applySheetOffset(e.clientY - startY, e.timeStamp || performance.now());
      });

      header.addEventListener("pointerup", endDragging);
      header.addEventListener("pointercancel", endDragging);

      // Allow pulling down from the sheet body when scrolled to the very top
      if (body) {
        body.addEventListener("pointerdown", (e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          if (
            e.target.closest(
              "button, input, select, textarea, a, label, .palette-swatch, .hue-slider",
            )
          )
            return;
          if (body.scrollTop > 0) return;

          bodyPullCandidate = true;
          activePointerId = e.pointerId;
          startX = e.clientX;
          startY = e.clientY;
          lastY = e.clientY;
          lastTime = e.timeStamp || performance.now();
          velocityY = 0;
        });

        body.addEventListener("pointermove", (e) => {
          if (e.pointerId !== activePointerId) return;
          if (bodyPullCandidate && !isDragging) {
            if (body.scrollTop > 0) {
              bodyPullCandidate = false;
              return;
            }
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
              bodyPullCandidate = false;
              return;
            }
            if (dy > 10) {
              bodyPullCandidate = false;
              isDragging = true;
              captureEl = body;
              startY = e.clientY;
              lastY = e.clientY;
              lastTime = e.timeStamp || performance.now();
              dialog.classList.add("dragging");
              try {
                body.setPointerCapture(e.pointerId);
              } catch {
                /* ignore */
              }
            }
            return;
          }
          if (!isDragging || captureEl !== body) return;
          if (e.cancelable) e.preventDefault();
          applySheetOffset(e.clientY - startY, e.timeStamp || performance.now());
        });

        body.addEventListener("pointerup", endDragging);
        body.addEventListener("pointercancel", endDragging);
      }
    });
  };

  // ------------------------------------------------------------------------
  // 18b. First-player Picker tab (Chwazi-style multi-touch selector)
  // ------------------------------------------------------------------------
  const PICKER_STANDARD_SHAPES = [
    {
      name: "triangle",
      markup:
        '<polygon class="picker-shape-path" points="50.00,6.00 88.11,72.00 11.89,72.00" />',
    },
    {
      name: "square",
      markup:
        '<rect class="picker-shape-path" x="19" y="19" width="62" height="62" rx="7" />',
    },
    {
      name: "diamond",
      markup:
        '<polygon class="picker-shape-path" points="50,7 77,50 50,93 23,50" />',
    },
    {
      name: "pentagon",
      markup:
        '<polygon class="picker-shape-path" points="50.00,7.50 90.42,36.87 74.98,84.38 25.02,84.38 9.58,36.87" />',
    },
    {
      name: "hexagon",
      markup:
        '<polygon class="picker-shape-path" points="50.00,7.50 86.81,28.75 86.81,71.25 50.00,92.50 13.19,71.25 13.19,28.75" />',
    },
    {
      name: "star",
      markup:
        '<polygon class="picker-shape-path" points="50.00,6.00 61.46,34.22 91.85,36.40 68.55,56.03 75.86,85.60 50.00,69.50 24.14,85.60 31.45,56.03 8.15,36.40 38.54,34.22" />',
    },
    {
      name: "octagon",
      markup:
        '<polygon class="picker-shape-path" points="50.00,7.00 61.86,21.36 80.41,19.59 78.64,38.14 93.00,50.00 78.64,61.86 80.41,80.41 61.86,78.64 50.00,93.00 38.14,78.64 19.59,80.41 21.36,61.86 7.00,50.00 21.36,38.14 19.59,19.59 38.14,21.36" />',
    },
    {
      name: "cross",
      markup:
        '<path class="picker-shape-path" d="M36,10 H64 V36 H90 V64 H64 V90 H36 V64 H10 V36 H36 Z" />',
    },
    {
      name: "heart",
      markup:
        '<path class="picker-shape-path" d="M50,90.94 C47.15,88.09 13.9,66.25 13.9,42.5 C13.9,29.2 24.35,20.65 35.75,20.65 C43.35,20.65 48.1,25.4 50,30.15 C51.9,25.4 56.65,20.65 64.25,20.65 C75.65,20.65 86.1,29.2 86.1,42.5 C86.1,66.25 52.85,88.09 50,90.94 Z" />',
    },
  ];

  // Seasonal Picker shape sets keyed by season ID from seasons.js
  const PICKER_SHAPE_SETS = {
    holiday: [
      {
        name: "snowflake",
        markup:
          '<polygon class="picker-shape-path" points="50,35 63,42.5 63,57.5 50,65 37,57.5 37,42.5" /><path class="picker-shape-detail" d="M50,10 V90 M15.4,30 L84.6,70 M84.6,30 L15.4,70 M41,19 L50,27 L59,19 M41,81 L50,73 L59,81 M21,42 L29,38 L27,29 M79,58 L71,62 L73,71 M73,29 L71,38 L79,42 M27,71 L29,62 L21,58" />',
      },
      {
        name: "evergreen",
        markup:
          '<path class="picker-shape-path" d="M50,10 L71,36 H60 L78,58 H64 L84,78 H57 V90 H43 V78 H16 L36,58 H22 L40,36 H29 Z" />',
      },
      {
        name: "ornament",
        markup:
          '<circle class="picker-shape-path" cx="50" cy="56" r="32" /><path class="picker-shape-detail" d="M41,24 V16 H59 V24 M45,16 C45,9 55,9 55,16 M22,56 Q36,46 50,56 T78,56" />',
      },
      {
        name: "bell",
        markup:
          '<path class="picker-shape-path" d="M50,18 C32,18 24,33 24,52 C24,64 18,70 15,74 H85 C82,70 76,64 76,52 C76,33 68,18 50,18 Z" /><path class="picker-shape-detail" d="M44,18 C44,11 56,11 56,18 M42,74 A8,8 0 0 0 58,74" />',
      },
      {
        name: "mitten",
        markup:
          '<path class="picker-shape-path" d="M32,74 V38 C32,20 66,20 66,38 V49 L76,44 C84,40 89,50 82,56 L66,68 V74 H32 Z" /><rect class="picker-shape-path" x="28" y="74" width="42" height="14" rx="5" />',
      },
      {
        name: "candle",
        markup:
          '<rect class="picker-shape-path" x="34" y="42" width="32" height="46" rx="5" /><path class="picker-shape-path" d="M50,10 C60,21 62,31 50,36 C38,31 40,21 50,10 Z" /><path class="picker-shape-detail" d="M24,88 H76" />',
      },
      {
        name: "gingerbread",
        markup:
          '<path class="picker-shape-path" d="M50,13 C59,13 65,20 64,29 C63,34 59,37 59,39 L78,41 C84,42 84,52 77,53 L62,55 L70,80 C72,87 62,90 58,83 L50,69 L42,83 C38,90 28,87 30,80 L38,55 L23,53 C16,52 16,42 22,41 L41,39 C41,37 37,34 36,29 C35,20 41,13 50,13 Z" />',
      },
      {
        name: "star-of-david",
        markup:
          '<polygon class="picker-shape-path" points="50,10 84.64,70 15.36,70" /><polygon class="picker-shape-path" points="50,90 15.36,30 84.64,30" />',
      },
      {
        name: "dreidel",
        markup:
          '<path class="picker-shape-path" d="M44,12 H56 V28 H76 V60 L50,89 L24,60 V28 H44 Z" /><path class="picker-shape-detail" d="M24,60 H76" />',
      },
    ],
  };

  const resolvePickerShapeSet = () => {
    const override = new URLSearchParams(window.location.search).get("shapeSet");
    if (override === "standard") {
      return { id: "standard", shapes: PICKER_STANDARD_SHAPES };
    }
    if (override && PICKER_SHAPE_SETS[override]) {
      return { id: override, shapes: PICKER_SHAPE_SETS[override] };
    }
    const season = getSessionSeason();
    if (season && PICKER_SHAPE_SETS[season.id]) {
      return { id: season.id, shapes: PICKER_SHAPE_SETS[season.id] };
    }
    return { id: "standard", shapes: PICKER_STANDARD_SHAPES };
  };

  const setupPicker = () => {
    const stage = $("#picker-stage");
    const circlesLayer = $("#picker-circles");
    const particlesLayer = $("#picker-particles");
    const winnerBgEl = $("#picker-winner-bg");
    const promptEl = $("#picker-prompt");
    const promptTitle = $("#picker-prompt-title");
    const promptSubtitle = $("#picker-prompt-subtitle");
    const statusEl = $("#picker-status");
    const modeBtn = $("#header-picker-mode");
    const modeText = $("#header-picker-mode-text");
    const tabsSlider = $("#tabs-slider");
    if (!stage || !circlesLayer) return;

    // Resolve seasonal shape set once on page load via shared seasons.js
    const sessionSeason = getSessionSeason();
    if (sessionSeason) {
      document.documentElement.dataset.season = sessionSeason.id;
    } else {
      delete document.documentElement.dataset.season;
    }
    const activeShapeSet = resolvePickerShapeSet();
    const activeShapes = activeShapeSet.shapes;
    stage.dataset.shapeSet = activeShapeSet.id;

    const PICKER_COUNTDOWN_MS = 3000;
    const PICKER_EXPLOSION_STAGGER_MS = 140;
    const PICKER_TEAM_REVEAL_STAGGER_MS = 180;
    const PICKER_PARTICLE_COUNT = 14;
    const PICKER_TEAM_SPARKLE_COUNT = 10;
    const ROTATION_MIN_DEG_PER_SEC = 36;
    // Stay below 60Hz/120Hz wagon-wheel stroboscopic harmonics (e.g. 5x14.4°=72° at 864°/s)
    const ROTATION_MAX_DEG_PER_SEC = 500;
    const ROTATION_SETTLED_DEG_PER_SEC = 24;
    const PICKER_FOLLOW_SLACK_PX = 12;
    const SWIPE_TRIGGER_PX = 64;
    const SWIPE_FLICK_PX = 36;
    const SWIPE_FLICK_VELOCITY = 0.3; // px/ms
    const SWIPE_AXIS_RATIO = 1.5;

    // Mode configuration — teamCount is parameterized for downstream multi-team support
    const pickerConfig = {
      mode: "single", // 'single' | 'teams'
      teamCount: 2,
    };

    const getMinFingers = () =>
      pickerConfig.mode === "teams" ? Math.max(2, pickerConfig.teamCount) : 2;

    let phase = "idle"; // 'idle' | 'waiting' | 'counting' | 'eliminating' | 'selected'
    const touches = new Map(); // pointerId -> { x, y, color, slot, shape, shapeSlot, angle, direction, el }
    const heldPointers = new Set(); // pointerIds still down during 'eliminating' / 'selected'
    let swipeCandidate = null; // { pointerId, startX, startY, startTime }
    let roundColorOrder = [];
    let roundShapeOrder = [];
    let lastChordName = null;
    let roundChord = null;
    let fallbackColorIndex = 0;
    let fallbackShapeIndex = 0;
    let nextDirection = 1;
    let countdownTimer = null;
    let countdownStartedAt = null;
    let eliminationTimers = [];
    let rotationRaf = null;
    let lastRotationTime = null;

    const shuffleIndices = (length) => {
      const slots = Array.from({ length }, (_, i) => i);
      for (let i = slots.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [slots[i], slots[j]] = [slots[j], slots[i]];
      }
      return slots;
    };

    const playPickerHaptic = (level) => {
      playHaptic(level === "major" ? ImpactStyle.Heavy : ImpactStyle.Light);
    };

    // Multi-touch needs a touchscreen; a mouse can only ever place one finger
    const hasTouchInput = () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia("(any-pointer: coarse)").matches;

    const setSliderLocked = (locked) => {
      if (!tabsSlider) return;
      if (locked) {
        const pickerPanel = document.getElementById("tab-picker");
        if (pickerPanel) {
          const targetX = pickerPanel.offsetLeft - tabsSlider.offsetLeft;
          if (Math.abs(tabsSlider.scrollLeft - targetX) > 1) {
            tabsSlider.scrollTo({ left: targetX, behavior: "instant" });
          }
        }
      }
      tabsSlider.style.overflowX = locked ? "hidden" : "";
    };

    const clearCountdown = () => {
      if (countdownTimer !== null) {
        clearTimeout(countdownTimer);
        countdownTimer = null;
      }
      countdownStartedAt = null;
      resetPickerChordSwell();
    };

    const clearEliminationTimers = () => {
      eliminationTimers.forEach((id) => clearTimeout(id));
      eliminationTimers = [];
    };

    const stopRotationLoop = () => {
      if (rotationRaf !== null) {
        cancelAnimationFrame(rotationRaf);
        rotationRaf = null;
      }
      lastRotationTime = null;
      delete stage.dataset.rotationSpeed;
    };

    const getRotationSpeed = (now) => {
      if (phase === "counting" && countdownStartedAt !== null) {
        const progress = Math.min(1, Math.max(0, (now - countdownStartedAt) / PICKER_COUNTDOWN_MS));
        return (
          ROTATION_MIN_DEG_PER_SEC +
          (ROTATION_MAX_DEG_PER_SEC - ROTATION_MIN_DEG_PER_SEC) * Math.pow(progress, 1.25)
        );
      }
      if (phase === "eliminating") return ROTATION_MAX_DEG_PER_SEC;
      if (phase === "selected") return ROTATION_SETTLED_DEG_PER_SEC;
      return ROTATION_MIN_DEG_PER_SEC;
    };

    const stepRotation = () => {
      rotationRaf = null;
      if (touches.size === 0 || prefersReducedMotion()) {
        lastRotationTime = null;
        return;
      }
      const now = performance.now();
      const dt = lastRotationTime === null ? 0 : Math.min(0.1, Math.max(0, (now - lastRotationTime) / 1000));
      lastRotationTime = now;

      const speed = getRotationSpeed(now);
      stage.dataset.rotationSpeed = speed.toFixed(1);

      touches.forEach((entry) => {
        entry.angle = (entry.angle + entry.direction * speed * dt) % 360;
        entry.el.style.setProperty("--rot", `${entry.angle.toFixed(2)}deg`);
      });

      rotationRaf = requestAnimationFrame(stepRotation);
    };

    const startRotationLoop = () => {
      if (prefersReducedMotion()) return;
      const now = performance.now();
      stage.dataset.rotationSpeed = getRotationSpeed(now).toFixed(1);
      if (rotationRaf !== null) return;
      lastRotationTime = now;
      rotationRaf = requestAnimationFrame(stepRotation);
    };

    const updateModeUI = () => {
      const isTeams = pickerConfig.mode === "teams";
      const label = isTeams ? `${pickerConfig.teamCount} teams` : "Pick 1";
      stage.dataset.mode = pickerConfig.mode;
      stage.dataset.teamCount = String(pickerConfig.teamCount);
      if (modeText) modeText.textContent = label;
      if (modeBtn) {
        modeBtn.setAttribute("aria-label", `Picker mode: ${label}`);
        modeBtn.classList.toggle("is-locked", phase !== "idle");
      }
    };

    const updatePrompt = () => {
      if (!promptEl) return;
      const isTeams = pickerConfig.mode === "teams";
      const minFingers = getMinFingers();
      if (phase === "idle") {
        promptEl.classList.remove("hidden");
        if (promptTitle) {
          promptTitle.textContent = isTeams
            ? `Place fingers for ${pickerConfig.teamCount} teams`
            : "Place fingers to choose";
        }
        if (promptSubtitle) {
          promptSubtitle.textContent = hasTouchInput()
            ? `${minFingers} or more players`
            : "Needs a touchscreen";
        }
      } else if (phase === "waiting") {
        promptEl.classList.remove("hidden");
        if (promptTitle) {
          promptTitle.textContent =
            minFingers > 2 ? "Waiting for more players" : "Waiting for another player";
        }
        if (promptSubtitle) promptSubtitle.textContent = "Hold to choose";
      } else {
        promptEl.classList.add("hidden");
      }
    };

    const selectRoundChord = () => {
      const bank = getPickerChordBank();
      const candidates = bank.filter((chord) => chord.name !== lastChordName);
      roundChord = candidates[Math.floor(Math.random() * candidates.length)];
      lastChordName = roundChord.name;
      stage.dataset.chord = roundChord.name;
      stage.dataset.instrument = getActivePickerInstrument().id;
    };

    const shuffleRoundPools = () => {
      const activePalette = palettes[state.settings.palette] || palettes.bold;
      roundColorOrder = shuffleIndices(activePalette.colors.length);
      roundShapeOrder = shuffleIndices(activeShapes.length);
      selectRoundChord();
      fallbackColorIndex = 0;
      fallbackShapeIndex = 0;
      nextDirection = 1;
    };

    const allocateColor = () => {
      const activePalette = palettes[state.settings.palette] || palettes.bold;
      const usedSlots = new Set();
      touches.forEach((entry) => {
        if (entry.slot !== null) usedSlots.add(entry.slot);
      });
      for (const slot of roundColorOrder) {
        if (!usedSlots.has(slot) && activePalette.colors[slot]) {
          return { color: activePalette.colors[slot], slot };
        }
      }
      // Fallback for 9+ simultaneous fingers: golden-angle spaced HSL hues
      // (as hex so getReadableTextColor can pick the winner's ink)
      const hue = Math.round(((++fallbackColorIndex) * 137.508) % 360);
      return { color: hslToHex(hue, 78, 54), slot: null };
    };

    const allocateShape = () => {
      const usedShapeSlots = new Set();
      touches.forEach((entry) => {
        if (entry.shapeSlot !== null) usedShapeSlots.add(entry.shapeSlot);
      });
      for (const shapeSlot of roundShapeOrder) {
        if (!usedShapeSlots.has(shapeSlot) && activeShapes[shapeSlot]) {
          return { shape: activeShapes[shapeSlot], shapeSlot };
        }
      }
      const fallbackSlot = fallbackShapeIndex++ % activeShapes.length;
      return { shape: activeShapes[fallbackSlot], shapeSlot: null };
    };

    const allocateNote = () => {
      if (!roundChord) selectRoundChord();
      const usedNoteSlots = new Set();
      touches.forEach((entry) => {
        if (typeof entry.noteSlot === "number") usedNoteSlots.add(entry.noteSlot);
      });
      let noteSlot = 0;
      while (usedNoteSlots.has(noteSlot)) noteSlot++;
      const notes = roundChord.notes;
      const octaveBoost = Math.floor(noteSlot / notes.length) * 12;
      const midi = Math.min(96, notes[noteSlot % notes.length] + octaveBoost);
      return { midi, noteSlot };
    };

    const positionCircle = (entry, clientX, clientY, { follow = false } = {}) => {
      const rect = stage.getBoundingClientRect();
      const fingerX = clientX - rect.left;
      const fingerY = clientY - rect.top;
      if (follow) {
        // A held finger's reported point wanders a few px, and jumps when another
        // finger lands. Keep the shape anchored until the finger pulls it past a
        // short leash, then drag it along so it never snaps.
        const dx = fingerX - entry.x;
        const dy = fingerY - entry.y;
        const dist = Math.hypot(dx, dy);
        if (dist <= PICKER_FOLLOW_SLACK_PX) return;
        const pull = (dist - PICKER_FOLLOW_SLACK_PX) / dist;
        entry.x += dx * pull;
        entry.y += dy * pull;
      } else {
        entry.x = fingerX;
        entry.y = fingerY;
      }
      entry.el.style.setProperty("--x", `${entry.x}px`);
      entry.el.style.setProperty("--y", `${entry.y}px`);
    };

    const spawnShockwave = (entry, color) => {
      if (!particlesLayer || prefersReducedMotion()) return;
      const ring = document.createElement("div");
      ring.className = "picker-shockwave";
      ring.dataset.color = color;
      ring.style.setProperty("--shockwave-color", color);
      particlesLayer.appendChild(ring);

      if (typeof ring.animate === "function") {
        const anim = ring.animate(
          [
            {
              transform: `translate3d(${entry.x - 56}px, ${entry.y - 56}px, 0) scale(0.65)`,
              opacity: 0.9,
            },
            {
              transform: `translate3d(${entry.x - 56}px, ${entry.y - 56}px, 0) scale(2.15)`,
              opacity: 0,
            },
          ],
          {
            duration: 420,
            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
            fill: "forwards",
          },
        );
        anim.onfinish = () => ring.remove();
        anim.oncancel = () => ring.remove();
      } else {
        ring.remove();
      }
    };

    const spawnGeometricExplosion = (
      entry,
      { count = PICKER_PARTICLE_COUNT, color = entry.color, shape = entry.shape } = {},
    ) => {
      if (!particlesLayer || prefersReducedMotion()) return;
      const shapeDef = activeShapes.find((s) => s.name === shape) || activeShapes[0];

      for (let i = 0; i < count; i++) {
        const particle = document.createElement("div");
        particle.className = "picker-particle";
        particle.dataset.color = color;
        particle.dataset.shape = shapeDef.name;
        const size = 12 + Math.round(Math.random() * 14);
        particle.style.setProperty("--particle-color", color);
        particle.style.setProperty("--particle-size", `${size}px`);
        particle.innerHTML = `<svg aria-hidden="true" viewBox="0 0 100 100">${shapeDef.markup}</svg>`;
        particlesLayer.appendChild(particle);

        const baseAngle = (Math.PI * 2 * i) / count;
        const angle = baseAngle + (Math.random() - 0.5) * 0.45;
        const distance = 70 + Math.random() * 85;
        const endX = entry.x + Math.cos(angle) * distance;
        const endY = entry.y + Math.sin(angle) * distance;
        const spin = (Math.random() < 0.5 ? -1 : 1) * (180 + Math.random() * 220);

        if (typeof particle.animate === "function") {
          const anim = particle.animate(
            [
              {
                transform: `translate3d(${entry.x - size / 2}px, ${entry.y - size / 2}px, 0) rotate(0deg) scale(1)`,
                opacity: 1,
              },
              {
                transform: `translate3d(${endX - size / 2}px, ${endY - size / 2}px, 0) rotate(${spin.toFixed(0)}deg) scale(0.15)`,
                opacity: 0,
              },
            ],
            {
              duration: 520,
              easing: "cubic-bezier(0.16, 1, 0.3, 1)",
              fill: "forwards",
            },
          );
          anim.onfinish = () => particle.remove();
          anim.oncancel = () => particle.remove();
        } else {
          particle.remove();
        }
      }
    };

    const stopAllPickerVoices = (fadeSec = 0.12) => {
      touches.forEach((entry) => entry.voice?.stop(fadeSec));
      resetPickerChordSwell();
    };

    const finalizeWinner = (winnerId) => {
      const winner = touches.get(winnerId);
      if (!winner) {
        resetPicker();
        return;
      }

      phase = "selected";
      const ink = getReadableTextColor(winner.color);
      winner.el.style.setProperty("--winner-ink", ink);
      winner.el.classList.add("is-winner");

      if (winnerBgEl) {
        winnerBgEl.style.setProperty("--winner-bg", winner.color);
        winnerBgEl.style.setProperty("--winner-x", `${winner.x}px`);
        winnerBgEl.style.setProperty("--winner-y", `${winner.y}px`);
        winnerBgEl.classList.add("active");
      }

      stopAllPickerVoices(0.22);
      playPickerHaptic("major");
      playPickerResolve(roundChord);
      if (statusEl) {
        const activePalette = palettes[state.settings.palette] || palettes.bold;
        const colorName = winner.slot !== null ? activePalette.names?.[winner.slot] : null;
        statusEl.textContent = colorName
          ? `${colorName} ${winner.shape} selected`
          : `${winner.shape[0].toUpperCase()}${winner.shape.slice(1)} selected`;
      }
      updatePrompt();
      updateModeUI();
    };

    const assignTeams = (ids, teamCount) => {
      const activePalette = palettes[state.settings.palette] || palettes.bold;
      const shuffledIds = [...ids];
      for (let i = shuffledIds.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffledIds[i], shuffledIds[j]] = [shuffledIds[j], shuffledIds[i]];
      }

      const teamOrder = shuffleIndices(teamCount);
      const teams = Array.from({ length: teamCount }, (_, t) => {
        const colorSlot = roundColorOrder[t];
        const color =
          colorSlot !== undefined && activePalette.colors[colorSlot]
            ? activePalette.colors[colorSlot]
            : `hsl(${Math.round(((t + 1) * 137.508) % 360)} 78% 54%)`;
        const shapeSlot = roundShapeOrder[t % roundShapeOrder.length];
        const shape = activeShapes[shapeSlot] || activeShapes[t % activeShapes.length];
        return { teamIndex: t, color, shape, memberIds: [] };
      });

      shuffledIds.forEach((id, i) => {
        const targetTeam = teamOrder[i % teamCount];
        teams[targetTeam].memberIds.push(id);
      });

      return teams;
    };

    const applyTeamToEntry = (entry, team, withEffects) => {
      entry.color = team.color;
      entry.shape = team.shape.name;
      entry.direction = team.teamIndex % 2 === 0 ? 1 : -1;
      entry.el.dataset.team = String(team.teamIndex);
      entry.el.dataset.color = team.color;
      entry.el.dataset.shape = team.shape.name;
      entry.el.style.setProperty("--circle-color", team.color);
      entry.el.innerHTML = `<svg class="picker-shape" aria-hidden="true" viewBox="0 0 100 100">${team.shape.markup}</svg>`;
      entry.el.classList.add("is-team-revealed");
      if (withEffects) {
        spawnShockwave(entry, team.color);
        spawnGeometricExplosion(entry, {
          count: PICKER_TEAM_SPARKLE_COUNT,
          color: team.color,
          shape: team.shape.name,
        });
      }
    };

    const selectPickerTeams = (ids) => {
      const teamCount = Math.max(2, pickerConfig.teamCount);
      const teams = assignTeams(ids, teamCount);

      if (prefersReducedMotion()) {
        teams.forEach((team) => {
          team.memberIds.forEach((id) => {
            const entry = touches.get(id);
            if (entry) applyTeamToEntry(entry, team, false);
          });
        });
        phase = "selected";
        stopAllPickerVoices(0.22);
        playPickerHaptic("major");
        playPickerResolve(roundChord);
        if (statusEl) statusEl.textContent = `${teamCount} teams selected`;
        updatePrompt();
        updateModeUI();
        return;
      }

      phase = "eliminating";
      clearEliminationTimers();

      teams.forEach((team, waveIndex) => {
        const timerId = setTimeout(() => {
          team.memberIds.forEach((id) => {
            const entry = touches.get(id);
            if (entry) applyTeamToEntry(entry, team, true);
          });
          if (waveIndex < teams.length - 1) {
            playPickerHaptic("minor");
            if (roundChord) {
              playPickerNote(
                roundChord.notes[waveIndex % roundChord.notes.length],
                { duration: 0.45, vol: 0.065 },
              );
            }
          } else {
            phase = "selected";
            stopAllPickerVoices(0.22);
            playPickerHaptic("major");
            playPickerResolve(roundChord);
            if (statusEl) statusEl.textContent = `${teamCount} teams selected`;
            updatePrompt();
            updateModeUI();
          }
        }, waveIndex * PICKER_TEAM_REVEAL_STAGGER_MS);
        eliminationTimers.push(timerId);
      });
    };

    const selectPickerWinner = () => {
      countdownTimer = null;
      countdownStartedAt = null;
      const ids = Array.from(touches.keys());
      const minFingers = getMinFingers();
      if (ids.length < minFingers) {
        phase = ids.length > 0 ? "waiting" : "idle";
        updatePrompt();
        updateModeUI();
        return;
      }

      heldPointers.clear();
      ids.forEach((id) => heldPointers.add(id));

      if (pickerConfig.mode === "teams") {
        selectPickerTeams(ids);
        return;
      }

      const winnerId = ids[Math.floor(Math.random() * ids.length)];
      const loserIds = ids.filter((id) => id !== winnerId);
      // Shuffle elimination order so defeated shapes pop in a fresh order
      for (let i = loserIds.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [loserIds[i], loserIds[j]] = [loserIds[j], loserIds[i]];
      }

      if (prefersReducedMotion()) {
        loserIds.forEach((id) => {
          const entry = touches.get(id);
          if (entry) {
            entry.voice?.stop(0.05);
            entry.el.remove();
            touches.delete(id);
          }
        });
        finalizeWinner(winnerId);
        return;
      }

      phase = "eliminating";
      clearEliminationTimers();

      loserIds.forEach((id, index) => {
        const timerId = setTimeout(() => {
          const entry = touches.get(id);
          if (!entry) return;
          entry.voice?.stop(0.05);
          entry.el.remove();
          touches.delete(id);
          spawnGeometricExplosion(entry);
          playPickerPop(entry.midi);
        }, index * PICKER_EXPLOSION_STAGGER_MS);
        eliminationTimers.push(timerId);
      });

      const revealTimerId = setTimeout(() => {
        finalizeWinner(winnerId);
      }, loserIds.length * PICKER_EXPLOSION_STAGGER_MS);
      eliminationTimers.push(revealTimerId);
    };

    const schedulePickerSelection = () => {
      clearCountdown();
      countdownStartedAt = performance.now();
      countdownTimer = setTimeout(selectPickerWinner, PICKER_COUNTDOWN_MS);
      schedulePickerChordSwell(PICKER_COUNTDOWN_MS);
      if (!prefersReducedMotion()) {
        stage.dataset.rotationSpeed = ROTATION_MIN_DEG_PER_SEC.toFixed(1);
      }
    };

    resetPicker = ({ immediate = false } = {}) => {
      clearCountdown();
      clearEliminationTimers();
      stopRotationLoop();
      stopAllPickerVoices(0.06);
      touches.forEach((entry) => entry.el.remove());
      touches.clear();
      heldPointers.clear();
      swipeCandidate = null;
      roundChord = null;
      delete stage.dataset.chord;
      delete stage.dataset.instrument;
      phase = "idle";
      setSliderLocked(false);
      if (particlesLayer) particlesLayer.innerHTML = "";
      if (winnerBgEl) {
        winnerBgEl.classList.remove("active");
        if (immediate) {
          winnerBgEl.style.removeProperty("--winner-bg");
          winnerBgEl.style.removeProperty("--winner-x");
          winnerBgEl.style.removeProperty("--winner-y");
        }
      }
      if (statusEl) statusEl.textContent = "";
      updatePrompt();
      updateModeUI();
    };

    const trySingleFingerSwipe = (e, isRelease = false) => {
      if (!swipeCandidate || swipeCandidate.pointerId !== e.pointerId) return false;
      if (phase !== "waiting" || touches.size !== 1) {
        swipeCandidate = null;
        return false;
      }
      const dx = e.clientX - swipeCandidate.startX;
      const dy = e.clientY - swipeCandidate.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      if (absX <= absY * SWIPE_AXIS_RATIO) return false;

      const pickerIdx = TABS.indexOf("picker");
      const targetTab = dx > 0 ? TABS[pickerIdx - 1] : TABS[pickerIdx + 1];
      if (!targetTab) return false;

      const elapsed = Math.max(1, performance.now() - swipeCandidate.startTime);
      const isDragSwipe = absX >= SWIPE_TRIGGER_PX;
      const isFlickSwipe =
        isRelease && absX >= SWIPE_FLICK_PX && absX / elapsed >= SWIPE_FLICK_VELOCITY;
      if (!isDragSwipe && !isFlickSwipe) return false;

      resetPicker();
      switchTab(targetTab);
      return true;
    };

    let nextLabVirtualId = -1;
    let labDemoTimers = [];
    const clearLabDemoTimers = () => {
      labDemoTimers.forEach((t) => clearTimeout(t));
      labDemoTimers = [];
    };

    const addPickerTouch = (e) => {
      if (state.currentTab !== "picker") return;
      if (e.pointerType === "mouse" && e.button !== 0) return;

      // In ?lab=1 mode on a laptop, mouse clicks pin/unpin virtual touch points
      // so multi-finger Picker rounds can be played with a single mouse/trackpad
      let pointerId = e.pointerId;
      const isPinnedLabClick = isLabMode && e.pointerType === "mouse";
      if (isPinnedLabClick) {
        clearLabDemoTimers();
        if (phase === "selected") {
          resetPicker();
          return;
        }
        if (phase === "eliminating") return;
        const rect = stage.getBoundingClientRect();
        const relX = e.clientX - rect.left;
        const relY = e.clientY - rect.top;
        for (const [id, existing] of touches.entries()) {
          if (id < 0 && Math.hypot(existing.x - relX, existing.y - relY) <= 56) {
            removePickerTouch({ pointerId: id, type: "pointercancel" });
            return;
          }
        }
        pointerId = nextLabVirtualId--;
      }

      if (phase === "eliminating" || phase === "selected" || touches.has(pointerId)) return;
      e.stopPropagation?.();

      if (pointerId >= 0) {
        try {
          stage.setPointerCapture(pointerId);
        } catch {
          /* ignore */
        }
      }

      const wasIdle = phase === "idle";
      if (wasIdle) {
        shuffleRoundPools();
        setSliderLocked(true);
      }

      const { color, slot } = allocateColor();
      const { shape, shapeSlot } = allocateShape();
      const { midi, noteSlot } = allocateNote();
      const el = document.createElement("div");
      el.className = "picker-circle";
      el.dataset.pointerId = String(pointerId);
      el.dataset.color = color;
      el.dataset.shape = shape.name;
      el.dataset.note = String(midi);
      el.style.setProperty("--circle-color", color);
      el.style.setProperty("--rot", "0deg");
      el.innerHTML = `<svg class="picker-shape" aria-hidden="true" viewBox="0 0 100 100">${shape.markup}</svg>`;
      circlesLayer.appendChild(el);

      const direction = nextDirection;
      nextDirection = -nextDirection;
      const voice = startPickerVoice(midi);
      const entry = {
        x: 0,
        y: 0,
        color,
        slot,
        shape: shape.name,
        shapeSlot,
        midi,
        noteSlot,
        voice,
        angle: 0,
        direction,
        el,
      };
      positionCircle(entry, e.clientX, e.clientY);
      touches.set(pointerId, entry);

      playPickerHaptic("minor");

      if (touches.size >= getMinFingers()) {
        swipeCandidate = null;
        phase = "counting";
        schedulePickerSelection();
      } else {
        phase = "waiting";
        if (wasIdle && !isPinnedLabClick) {
          swipeCandidate = {
            pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startTime: performance.now(),
          };
        } else {
          swipeCandidate = null;
        }
      }
      startRotationLoop();
      updatePrompt();
      updateModeUI();
    };

    const movePickerTouch = (e) => {
      if (trySingleFingerSwipe(e, false)) return;
      const entry = touches.get(e.pointerId);
      if (!entry) return;
      positionCircle(entry, e.clientX, e.clientY, { follow: true });
    };

    const removePickerTouch = (e) => {
      if (phase === "eliminating" || phase === "selected") {
        if (!heldPointers.has(e.pointerId)) return;
        heldPointers.delete(e.pointerId);
        if (heldPointers.size === 0) {
          resetPicker();
        }
        return;
      }

      if (e.type === "pointerup" && trySingleFingerSwipe(e, true)) return;

      const entry = touches.get(e.pointerId);
      if (!entry) return;
      entry.voice?.stop(0.12);
      entry.el.remove();
      touches.delete(e.pointerId);
      if (swipeCandidate?.pointerId === e.pointerId) {
        swipeCandidate = null;
      }

      if (touches.size >= getMinFingers()) {
        phase = "counting";
        schedulePickerSelection();
        updatePrompt();
      } else if (touches.size > 0) {
        clearCountdown();
        phase = "waiting";
        if (!prefersReducedMotion()) {
          stage.dataset.rotationSpeed = ROTATION_MIN_DEG_PER_SEC.toFixed(1);
        }
        updatePrompt();
      } else {
        resetPicker();
      }
    };

    if (modeBtn) {
      modeBtn.addEventListener("click", () => {
        if (state.currentTab !== "picker" || phase !== "idle") return;
        pickerConfig.mode = pickerConfig.mode === "single" ? "teams" : "single";
        playSelectionHaptic();
        updateModeUI();
        updatePrompt();
      });
    }

    updateModeUI();
    updatePrompt();

    stage.addEventListener("pointerdown", addPickerTouch);
    stage.addEventListener("pointermove", movePickerTouch);
    stage.addEventListener("pointerup", removePickerTouch);
    stage.addEventListener("pointercancel", removePickerTouch);
    stage.addEventListener("contextmenu", (e) => e.preventDefault());

    document.addEventListener("visibilitychange", () => {
      if (document.hidden && phase !== "idle") {
        resetPicker({ immediate: true });
      }
    });
    if (!isLabMode) {
      window.addEventListener("blur", () => {
        if (phase !== "idle") {
          resetPicker({ immediate: true });
        }
      });
    }
    if (isLabMode) {
      stage.__simulateLabFingers = (count = 5) => {
        clearLabDemoTimers();
        resetPicker({ immediate: true });
        const rect = stage.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const rx = Math.max(70, Math.min(rect.width * 0.3, 130));
        const ry = Math.max(80, Math.min(rect.height * 0.3, 165));
        const total = Math.max(2, Math.min(8, count));
        for (let i = 0; i < total; i++) {
          const angle = -Math.PI / 2 + (i * 2 * Math.PI) / total;
          const tId = setTimeout(() => {
            addPickerTouch({
              pointerId: nextLabVirtualId--,
              pointerType: "touch",
              button: 0,
              clientX: Math.round(cx + Math.cos(angle) * rx),
              clientY: Math.round(cy + Math.sin(angle) * ry),
            });
          }, i * 130);
          labDemoTimers.push(tId);
        }
      };
    }
    updatePrompt();
  };

  // Android / native hardware Back navigation: close topmost open dialog first,
  // then return from Dice/Timer/Picker to Counters, before letting the OS exit
  const handleBackNavigation = ({ canGoBack = false } = {}) => {
    // Topmost is the one opened last, not the last in the markup: the confirm
    // sheet comes before History in index.html but opens on top of it
    const openDialogs = [...document.querySelectorAll("dialog[open]")]
      .filter((d) => !d.classList.contains("closing"))
      .sort((a, b) => Number(a.dataset.openSeq || 0) - Number(b.dataset.openSeq || 0));
    if (openDialogs.length > 0) {
      openDialogs[openDialogs.length - 1].close();
      return true;
    }
    if (state.currentTab !== "counters") {
      switchTab("counters");
      return true;
    }
    if (Capacitor.isNativePlatform()) {
      if (canGoBack) {
        window.history.back();
      } else {
        CapApp.exitApp();
      }
    }
    return false;
  };

  // ------------------------------------------------------------------------
  // 19. Initialization Bootstrap routine
  // ------------------------------------------------------------------------
  const init = async () => {
    await loadStateFromStorage();

    // Core Layout options loaded
    document.documentElement.setAttribute("data-layout", state.settings.layout);

    // Dialog sheets binds
    setupDialogBackdrops();
    setupOptionsDialog();
    setupMainMenuDialog();
    setupCalculatorDialog();
    setupEditCounterDialog();
    setupEditValueDialog();
    setupSignToggles();
    setupHistoryDialog();
    setupHistoricCountersDialog();
    setupConfirmDialog();
    setupToast();

    // Dynamic lists compile
    populateCalculatorQuickAdds();
    renderCountersList();
    updateHistoricCountersTriggers();

    // Events bind
    bindDOMEvents();
    bindSettingsActions();

    // Extras
    setupPlaceholdersInteractions();
    setupPicker();
    setupBottomSheetDragging();
    setupCardDragDrop();

    if (Capacitor.isNativePlatform()) {
      CapApp.addListener("backButton", handleBackNavigation).catch((err) =>
        log.warn("Back button listener failed:", err),
      );
    }
    document.addEventListener("counters:back", () => {
      handleBackNavigation();
    });

    // Re-apply keep awake when app comes to foreground
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.settings.keepAwake) {
        KeepAwake.keepAwake().catch((err) =>
          log.warn("KeepAwake failed on resume:", err),
        );
      }
    });

    // Web: another tab changed saved state. Reload it, otherwise our stale copy
    // overwrites theirs on the next save. (Never fires on native or in lab mode.)
    if (!isLabMode) {
      window.addEventListener("storage", async (e) => {
        if (
          e.key !== null &&
          !/counters-(list|settings|history|name-history)$/.test(e.key)
        ) {
          return;
        }
        await loadStateFromStorage();
        document.documentElement.setAttribute("data-layout", state.settings.layout);
        syncThemeSetting();
        renderPaletteSetting();
        renderEditPaletteSwatches();
        populateCalculatorQuickAdds();
        renderCountersList();
        renderHistory();
        updateHistoricCountersTriggers();
        const historicDialog = $("#historic-counters-dialog");
        if (historicDialog?.open) {
          if (state.historicCounters.length === 0) {
            historicDialog.close();
          } else {
            renderHistoricCountersList();
          }
        }
      });
    }

    if (isLabMode) {
      window.__countersLab = {
        getState: () => state,
        sync({
          paletteKey,
          paletteDef,
          instrumentDef,
          counters,
          layout,
          theme,
          themeHue,
          soundEnabled,
          previewChime = false,
        } = {}) {
          if (
            activeLabCandidateKey &&
            !PALETTES[activeLabCandidateKey] &&
            activeLabCandidateKey !== paletteKey
          ) {
            delete palettes[activeLabCandidateKey];
            delete PALETTE_INSTRUMENTS[activeLabCandidateKey];
            activeLabCandidateKey = null;
          }
          if (paletteKey && paletteDef && !PALETTES[paletteKey]) {
            palettes[paletteKey] = paletteDef;
            if (instrumentDef) PALETTE_INSTRUMENTS[paletteKey] = instrumentDef;
            activeLabCandidateKey = paletteKey;
          } else if (paletteKey && PALETTES[paletteKey] && instrumentDef) {
            PALETTE_INSTRUMENTS[paletteKey] = instrumentDef;
          }
          if (paletteKey && palettes[paletteKey]) {
            state.settings.palette = paletteKey;
          }
          if (typeof soundEnabled === "boolean") {
            state.settings.soundEnabled = soundEnabled;
            const soundCheckbox = $("#setting-sound");
            if (soundCheckbox) soundCheckbox.checked = soundEnabled;
          }
          if (theme && ["dark", "light", "system"].includes(theme)) {
            state.settings.theme = theme;
            applyTheme(theme);
          }
          if (typeof themeHue === "number") {
            state.settings.themeHue = themeHue;
            applyAccentTokens(themeHue);
            const hueInput = $("#setting-theme-hue");
            if (hueInput) hueInput.value = String(themeHue);
          }
          if (layout && ["grid", "list"].includes(layout)) {
            state.settings.layout = layout;
            document.documentElement.setAttribute("data-layout", layout);
          }
          if (Array.isArray(counters)) {
            state.counters = counters.map((c) => ({ ...c }));
          }
          syncThemeSetting();
          renderPaletteSetting();
          renderEditPaletteSwatches();
          renderCountersList();
          if (state.activeCounterIdForCalc && $("#calculator-dialog")?.open) {
            const c = state.counters.find(
              (item) => item.id === state.activeCounterIdForCalc,
            );
            if (c) setSheetTheme($("#calculator-dialog"), getCounterHex(c));
          }
          if (state.activeCounterIdForEdit && $("#edit-counter-dialog")?.open) {
            const c = state.counters.find(
              (item) => item.id === state.activeCounterIdForEdit,
            );
            if (c) setSheetTheme($("#edit-counter-dialog"), getCounterHex(c));
          }
          if (previewChime) {
            playPickerInstrumentPreview();
          }
        },
        audition(kind) {
          if (kind === "chime") {
            playPickerInstrumentPreview();
          } else if (kind === "chord") {
            const bank = getPickerChordBank();
            playPickerResolve(bank[Math.floor(Math.random() * bank.length)]);
          } else if (kind === "pop") {
            playPickerPop(64);
          }
        },
        simulatePicker(count = 5) {
          switchTab("picker");
          requestAnimationFrame(() => {
            $("#picker-stage")?.__simulateLabFingers?.(count);
          });
        },
      };
    }

    // Set dynamic version from package.json via Vite define injection
    const appVersion =
      window.__APP_VERSION__ ||
      (typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.0.0");
    const commitHash = window.__COMMIT_HASH__ || "unknown";
    const isDirty = window.__IS_DIRTY__ ? "+" : "";

    // Startup banner
    console.log(`🔢 Counters v${appVersion} (${commitHash}${isDirty})`);

    const versionEl = document.getElementById("about-app-version");
    if (versionEl) {
      versionEl.textContent = `Counters v${appVersion}`;
    }

    if (!isLabMode) {
      // Register right away instead of waiting for window load, which a stalled
      // third-party request (e.g. analytics) can delay indefinitely
      registerSW({
        immediate: true,
        onOfflineReady() {
          log.info("App ready to work offline");
        },
        onRegistered(reg) {
          if (!reg) return;
          document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") {
              reg.update().catch(() => {
                /* ignore when offline */
              });
            }
          });
        },
      });
    }
  };

  // Bootstrap when DOM ready
  document.addEventListener("DOMContentLoaded", init);
})();
