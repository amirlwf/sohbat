import assert from 'node:assert/strict';
import test from 'node:test';
import { APP_ICON_KEY, getStoredAppIcon, normalizeAppIconVariant, storeAppIcon } from './appIcon.ts';

test('app icon defaults to light', () => {
  assert.equal(normalizeAppIconVariant(null), 'light');
  assert.equal(normalizeAppIconVariant('sepia'), 'light');
  assert.equal(getStoredAppIcon(null), 'light');
});

test('app icon choice persists', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
  storeAppIcon('dark', storage);
  assert.equal(map.get(APP_ICON_KEY), 'dark');
  assert.equal(getStoredAppIcon(storage), 'dark');
});
