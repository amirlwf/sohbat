export type MicPermissionState = 'unknown' | 'prompt' | 'granted' | 'denied' | 'unsupported';

export function classifyMicError(err: unknown): MicPermissionState {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'denied';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return 'unsupported';
  }
  return 'unknown';
}

/** Best-effort permission query; some browsers throw for 'microphone'. */
export async function queryMicPermission(): Promise<MicPermissionState> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return 'unsupported';
  try {
    const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
    if (status?.state === 'granted' || status?.state === 'denied' || status?.state === 'prompt') {
      return status.state;
    }
  } catch {
    // Fall through: the request itself will reveal the state.
  }
  return 'unknown';
}

export async function watchMicPermission(
  onChange: (state: MicPermissionState) => void,
): Promise<() => void> {
  try {
    const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
    if (!status) return () => undefined;
    const listener = () => onChange(status.state as MicPermissionState);
    status.addEventListener?.('change', listener);
    return () => status.removeEventListener?.('change', listener);
  } catch {
    return () => undefined;
  }
}

/** Requests the microphone and immediately releases it; only permission matters here. */
export async function requestMicPermission(): Promise<MicPermissionState> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return 'unsupported';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return 'granted';
  } catch (err) {
    return classifyMicError(err);
  }
}
