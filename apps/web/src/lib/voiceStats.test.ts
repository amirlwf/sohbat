import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractVoiceStats, isMicEnabled } from './voiceStats.ts';

test('isMicEnabled follows mute, deafen, mode and push-to-talk', () => {
  assert.equal(isMicEnabled({ muted: false, deafened: false, mode: 'vad', pttHeld: false }), true);
  assert.equal(isMicEnabled({ muted: false, deafened: false, mode: 'ptt', pttHeld: false }), false);
  assert.equal(isMicEnabled({ muted: false, deafened: false, mode: 'ptt', pttHeld: true }), true);
  assert.equal(isMicEnabled({ muted: true, deafened: false, mode: 'ptt', pttHeld: true }), false);
  assert.equal(isMicEnabled({ muted: false, deafened: true, mode: 'vad', pttHeld: true }), false);
});

test('extractVoiceStats reads only reported values', () => {
  const report = [
    { id: 'pair', type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.042 },
    { id: 'in', type: 'inbound-rtp', kind: 'audio', jitter: 0.003, packetsLost: 2, packetsReceived: 98, bytesReceived: 8000 },
    { id: 'out', type: 'outbound-rtp', kind: 'audio', bytesSent: 4000 },
    { id: 'video', type: 'inbound-rtp', kind: 'video', jitter: 0.5, packetsLost: 50, packetsReceived: 50, bytesReceived: 99999 },
  ];
  const { stats, sample } = extractVoiceStats([report, report], { bytes: 2000, at: 1000 }, 2000);
  assert.equal(stats.rttMs, 42);
  assert.equal(stats.jitterMs, 3);
  assert.equal(stats.packetLossPercent, 2);
  assert.equal(stats.bitrateKbps, 80);
  assert.deepEqual(sample, { bytes: 12000, at: 2000 });
});

test('extractVoiceStats leaves unreported values null', () => {
  const { stats, sample } = extractVoiceStats([[]], null, 1000);
  assert.deepEqual(stats, { rttMs: null, jitterMs: null, packetLossPercent: null, bitrateKbps: null });
  assert.equal(sample, null);
});
