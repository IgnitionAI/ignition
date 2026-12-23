import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const webRoot = resolve(import.meta.dirname, '..');

describe('IgnitionAI PWA readiness', () => {
  it('ships a valid web app manifest with existing icons, maskable icon, and shortcuts', () => {
    const manifestPath = resolve(webRoot, 'public/manifest.webmanifest');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

    expect(manifest.name).toContain('IgnitionAI');
    expect(manifest.short_name).toBe('IgnitionAI');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBeTruthy();
    expect(manifest.scope).toBe('/');
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);

    const icons = manifest.icons as { src: string; sizes: string; purpose?: string }[];
    expect(icons.some((icon) => icon.sizes === '192x192')).toBe(true);
    expect(icons.some((icon) => icon.sizes === '512x512')).toBe(true);
    expect(icons.some((icon) => icon.purpose === 'maskable')).toBe(true);

    for (const icon of icons) {
      const iconPath = resolve(webRoot, 'public', icon.src.replace(/^\//, ''));
      expect(existsSync(iconPath), `Missing icon ${icon.src}`).toBe(true);
      expect(statSync(iconPath).size).toBeGreaterThan(0);
    }

    expect(existsSync(resolve(webRoot, 'public/icons/apple-touch-icon.png'))).toBe(true);
    expect(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 3).toBe(true);
  });

  it('ships a syntactically valid service worker with offline fallback, SKIP_WAITING, and Range bypass', () => {
    const swPath = resolve(webRoot, 'public/sw.js');
    expect(existsSync(swPath)).toBe(true);
    const code = readFileSync(swPath, 'utf8');

    expect(() => new vm.Script(code, { filename: 'sw.js' })).not.toThrow();
    expect(code).toContain('/offline');
    expect(code).toContain('SKIP_WAITING');
    expect(code).toContain("request.headers.has('range')");
    expect(code).toContain('self.clients.claim()');
    expect(code).toContain('jepa');
  });

  it('wires viewport, manifest, Apple Touch icon, and PwaManager in app/layout.tsx', () => {
    const layout = readFileSync(resolve(webRoot, 'app/layout.tsx'), 'utf8');
    expect(layout).toContain('export const viewport');
    expect(layout).toContain("themeColor: '#0f172a'");
    expect(layout).toContain("manifest: '/manifest.webmanifest'");
    expect(layout).toContain('/icons/apple-touch-icon.png');
    expect(layout).toContain('<PwaManager');
  });

  it('excludes /offline from locale proxy redirects and sets no-cache headers for /sw.js', () => {
    const proxy = readFileSync(resolve(webRoot, 'proxy.ts'), 'utf8');
    expect(proxy).toContain("pathname === '/offline'");

    const nextConfig = readFileSync(resolve(webRoot, 'next.config.mjs'), 'utf8');
    expect(nextConfig).toContain("source: '/sw.js'");
    expect(nextConfig).toContain('no-cache, no-store, must-revalidate');
    expect(nextConfig).toContain("source: '/manifest.webmanifest'");
  });

  it('includes the offline fallback page route with EN/FR and online recovery', () => {
    const offlinePath = resolve(webRoot, 'app/offline/page.tsx');
    expect(existsSync(offlinePath)).toBe(true);
    const offline = readFileSync(offlinePath, 'utf8');
    expect(offline).toContain("window.addEventListener('online'");
    expect(offline).toContain('Vous êtes hors ligne');
    expect(offline).toContain("You're offline");
    expect(offline).toContain('/icons/icon-192.png');
  });

  it('supports standalone safe-area insets, overscroll control, and iOS Safari install guidance', () => {
    const css = readFileSync(resolve(webRoot, 'app/css/style.css'), 'utf8');
    expect(css).toContain('display-mode: standalone');
    expect(css).toContain('overscroll-behavior-y: none');

    const header = readFileSync(resolve(webRoot, 'components/ui/header.tsx'), 'utf8');
    expect(header).toContain('safe-area-inset-top');

    const pwaManager = readFileSync(resolve(webRoot, 'components/ui/pwa-manager.tsx'), 'utf8');
    expect(pwaManager).toContain('safe-area-inset-bottom');
    expect(pwaManager).toContain('isIosSafari');
    expect(pwaManager).toContain("Sur l'écran d'accueil");
  });
});
