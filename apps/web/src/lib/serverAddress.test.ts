import assert from 'node:assert/strict';
import test from 'node:test';
import { getDefaultApiUrl, getStoredApiUrl, normalizeServerAddress, setStoredApiUrl } from './serverAddress.ts';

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

test('default api url is same-origin on a SohBat server, local in apps/dev', () => {
  const loc = (protocol: string, hostname: string, port: string, origin: string) => ({
    protocol, hostname, port, origin,
  });
  assert.equal(getDefaultApiUrl(undefined, loc('https:', 'voice.example.com', '', 'https://voice.example.com')), 'https://voice.example.com');
  assert.equal(getDefaultApiUrl(undefined, loc('http:', '203.0.113.10', '8080', 'http://203.0.113.10:8080')), 'http://203.0.113.10:8080');
  assert.equal(getDefaultApiUrl(undefined, loc('http:', '127.0.0.1', '54321', 'http://127.0.0.1:54321')), 'http://localhost:8787');
  assert.equal(getDefaultApiUrl(undefined, loc('https:', 'localhost', '', 'https://localhost')), 'http://localhost:8787');
  assert.equal(getDefaultApiUrl('https://api.example.com', loc('https:', 'voice.example.com', '', 'https://voice.example.com')), 'https://api.example.com');
});
