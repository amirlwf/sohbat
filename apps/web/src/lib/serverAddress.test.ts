import assert from 'node:assert/strict';
import test from 'node:test';
import { getStoredApiUrl, normalizeServerAddress, setStoredApiUrl } from './serverAddress.ts';

test('normalizeServerAddress accepts origins and bare LAN hosts', () => {
  assert.equal(normalizeServerAddress(' http://localhost:8787/ '), 'http://localhost:8787');
  assert.equal(normalizeServerAddress('192.168.1.20:8787'), 'http://192.168.1.20:8787');
  assert.equal(normalizeServerAddress('https://sohbat.example.com'), 'https://sohbat.example.com');
});

test('normalizeServerAddress rejects paths, credentials, and bad schemes', () => {
  assert.throws(() => normalizeServerAddress('http://localhost:8787/api'));
  assert.throws(() => normalizeServerAddress('http://user:pass@localhost:8787'));
  assert.throws(() => normalizeServerAddress('ftp://localhost:8787'));
  assert.throws(() => normalizeServerAddress(''));
});

test('stored api url round-trips and damaged values fall back', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
  assert.equal(setStoredApiUrl('10.0.0.5:8787', storage), 'http://10.0.0.5:8787');
  assert.equal(getStoredApiUrl('http://localhost:8787', storage), 'http://10.0.0.5:8787');
  map.set('sohbat.apiUrl', 'not a url with spaces');
  assert.equal(getStoredApiUrl('http://localhost:8787', storage), 'http://localhost:8787');
});
