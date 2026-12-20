import { test, expect } from './fixtures.js';

const openMenu = async (page) => {
  await page.locator('#btn-open-options').click();
  await expect(page.locator('#main-menu-dialog')).toBeVisible();
};

test('hides app store links in menu on desktop browsers', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', {
      value: { platform: 'macOS', mobile: false },
      configurable: true,
    });
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      configurable: true,
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 0,
      configurable: true,
    });
    const origMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      if (query === '(pointer: coarse) and (hover: none)') {
        return { matches: false, media: query, addEventListener() {}, removeEventListener() {} };
      }
      return origMatchMedia(query);
    };
  });

  await page.goto('/');
  await openMenu(page);

  await expect(page.locator('#menu-app-store-divider')).toBeHidden();
  await expect(page.locator('#menu-link-app-store')).toBeHidden();
  await expect(page.locator('#menu-link-google-play')).toBeHidden();
});

test('shows only Google Play in menu on Android tablets regardless of screen size', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', {
      value: { platform: 'Android', mobile: false },
      configurable: true,
    });
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      configurable: true,
    });
  });

  await page.goto('/');
  await openMenu(page);

  await expect(page.locator('#menu-app-store-divider')).toBeVisible();
  await expect(page.locator('#menu-link-google-play')).toBeVisible();
  await expect(page.locator('#menu-link-app-store')).toBeHidden();
});

test('shows only App Store in menu on iPhone', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      configurable: true,
    });
  });

  await page.goto('/');
  await openMenu(page);

  await expect(page.locator('#menu-app-store-divider')).toBeVisible();
  await expect(page.locator('#menu-link-app-store')).toBeVisible();
  await expect(page.locator('#menu-link-google-play')).toBeHidden();
});

test('shows only App Store in menu on iPad using desktop Safari UA', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
      configurable: true,
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 5,
      configurable: true,
    });
  });

  await page.goto('/');
  await openMenu(page);

  await expect(page.locator('#menu-app-store-divider')).toBeVisible();
  await expect(page.locator('#menu-link-app-store')).toBeVisible();
  await expect(page.locator('#menu-link-google-play')).toBeHidden();
});

test('shows both store links in menu on unrecognized touch-only mobile browsers', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (X11; Linux x86_64) CustomMobileBrowser/1.0',
      configurable: true,
    });
    const origMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      if (query === '(pointer: coarse) and (hover: none)') {
        return { matches: true, media: query, addEventListener() {}, removeEventListener() {} };
      }
      return origMatchMedia(query);
    };
  });

  await page.goto('/');
  await openMenu(page);

  await expect(page.locator('#menu-app-store-divider')).toBeVisible();
  await expect(page.locator('#menu-link-app-store')).toBeVisible();
  await expect(page.locator('#menu-link-google-play')).toBeVisible();
});
