export type VoiceMode = 'ptt' | 'vad';

export interface MicControlState {
  muted: boolean;
  deafened: boolean;
  mode: VoiceMode;
  pttHeld: boolean;
}

/** The single rule for whether the local microphone publication is enabled. */
export function isMicEnabled({ muted, deafened, mode, pttHeld }: MicControlState): boolean {
  if (muted || deafened) return false;
  return mode === 'vad' || pttHeld;
}

export interface VoiceStats {
  rttMs: number | null;
  jitterMs: number | null;
  packetLossPercent: number | null;
  bitrateKbps: number | null;
}

export const EMPTY_VOICE_STATS: VoiceStats = {
  rttMs: null,
  jitterMs: null,
  packetLossPercent: null,
  bitrateKbps: null,
};

export interface ByteSample {
  bytes: number;
  at: number;
}

type RawStat = Record<string, unknown>;

function num(stat: RawStat, key: string): number | null {
  const value = stat[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isAudioStat(stat: RawStat): boolean {
  const kind = stat.kind ?? stat.mediaType;
  return kind === undefined || kind === 'audio';
}

/**
 * Extracts measured values from WebRTC stats reports. Anything the browser
 * did not report stays null so the UI can show a dash instead of a guess.
 * Reports from several tracks are merged and de-duplicated by stat id,
 * because a single peer connection can surface in more than one report.
 */
export function extractVoiceStats(
  reports: Iterable<Iterable<RawStat>>,
  previous: ByteSample | null,
  now: number = Date.now(),
): { stats: VoiceStats; sample: ByteSample | null } {
  const seen = new Set<string>();
  let rttSeconds: number | null = null;
  let jitterSeconds: number | null = null;
  let inboundLost = 0;
  let inboundReceived = 0;
  let hasInboundPackets = false;
  let fractionLost: number | null = null;
  let totalBytes = 0;
  let hasBytes = false;

  for (const report of reports) {
    for (const stat of report) {
      const id = typeof stat.id === 'string' ? stat.id : null;
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      if (!isAudioStat(stat) && stat.type !== 'candidate-pair') continue;

      if (stat.type === 'candidate-pair') {
        const nominated = stat.nominated === true || stat.selected === true || stat.state === 'succeeded';
        const rtt = num(stat, 'currentRoundTripTime');
        if (nominated && rtt !== null && rtt > 0) {
          rttSeconds = rttSeconds === null ? rtt : Math.max(rttSeconds, rtt);
        }
      } else if (stat.type === 'remote-inbound-rtp') {
        const rtt = num(stat, 'roundTripTime');
        if (rtt !== null && rtt > 0 && rttSeconds === null) rttSeconds = rtt;
        const jitter = num(stat, 'jitter');
        if (jitter !== null) jitterSeconds = jitterSeconds === null ? jitter : Math.max(jitterSeconds, jitter);
        const fraction = num(stat, 'fractionLost');
        if (fraction !== null) fractionLost = fractionLost === null ? fraction : Math.max(fractionLost, fraction);
      } else if (stat.type === 'inbound-rtp') {
        const jitter = num(stat, 'jitter');
        if (jitter !== null) jitterSeconds = jitterSeconds === null ? jitter : Math.max(jitterSeconds, jitter);
        const lost = num(stat, 'packetsLost');
        const received = num(stat, 'packetsReceived');
        if (lost !== null || received !== null) {
          hasInboundPackets = true;
          inboundLost += Math.max(0, lost ?? 0);
          inboundReceived += Math.max(0, received ?? 0);
        }
        const bytes = num(stat, 'bytesReceived');
        if (bytes !== null) {
          hasBytes = true;
          totalBytes += bytes;
        }
      } else if (stat.type === 'outbound-rtp') {
        const bytes = num(stat, 'bytesSent');
        if (bytes !== null) {
          hasBytes = true;
          totalBytes += bytes;
        }
      }
    }
  }

  let packetLossPercent: number | null = null;
  if (hasInboundPackets && inboundReceived + inboundLost > 0) {
    packetLossPercent = (inboundLost / (inboundReceived + inboundLost)) * 100;
  } else if (fractionLost !== null) {
    packetLossPercent = fractionLost * 100;
  }

  let bitrateKbps: number | null = null;
  if (hasBytes && previous && now > previous.at && totalBytes >= previous.bytes) {
    const elapsedSeconds = (now - previous.at) / 1000;
    bitrateKbps = ((totalBytes - previous.bytes) * 8) / elapsedSeconds / 1000;
  }

  return {
    stats: {
      rttMs: rttSeconds === null ? null : rttSeconds * 1000,
      jitterMs: jitterSeconds === null ? null : jitterSeconds * 1000,
      packetLossPercent,
      bitrateKbps,
    },
    sample: hasBytes ? { bytes: totalBytes, at: now } : null,
  };
}
