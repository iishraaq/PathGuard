import type { TelemetryPayload } from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLegacyTelemetry(bytes: ArrayLike<number>): TelemetryPayload | null {
  if (bytes.length >= 4) {
    const xPosition = bytes[1];
    return {
      obj: 'none',
      conf: 0,
      pos: xPosition < 32 ? 'left' : xPosition > 64 ? 'right' : 'center',
      dist: bytes[2],
      alert: bytes[3] === 2 ? 'danger' : bytes[3] === 1 ? 'caution' : 'clear',
    };
  }

  if (bytes.length === 1) {
    return {
      obj: 'none',
      conf: 0,
      pos: 'center',
      dist: bytes[0],
      alert: 'clear',
    };
  }

  return null;
}

export function parseTelemetry(bytes: ArrayLike<number>): TelemetryPayload | null {
  if (bytes.length === 0) return null;
  if (bytes[0] !== 123) return parseLegacyTelemetry(bytes);

  try {
    const text = String.fromCharCode(...Array.from(bytes));
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) return null;

    const { obj, conf, pos, dist, alert } = value;
    if (
      typeof obj !== 'string' ||
      typeof conf !== 'number' ||
      !Number.isFinite(conf) ||
      (pos !== 'left' && pos !== 'center' && pos !== 'right') ||
      typeof dist !== 'number' ||
      !Number.isFinite(dist) ||
      typeof alert !== 'string'
    ) {
      return null;
    }

    return { obj, conf, pos, dist, alert };
  } catch {
    console.warn('Invalid JSON telemetry received.');
    return null;
  }
}

// Legacy distance decoder retained for compatibility with older packet formats.
export function parseDistanceCm(bytes: ArrayLike<number>): number | null {
  return parseTelemetry(bytes)?.dist ?? null;
}
