// Turns the bytes the ESP32 sends into a distance. Pure function so it is easy to test.
// Firmware packet (sendAlertToApp in PathGuard.ino), 4 bytes:
//   [0] hazardId  (0 = LiDAR obstacle)
//   [1] xPos      (48 = centre)
//   [2] distance  in cm, capped at 255
//   [3] zone      (1 = caution < 150 cm, 2 = danger < 80 cm)
// A single byte is also accepted and read as the distance in cm.

// This got changed a lot
export function parseDistanceCm(bytes: ArrayLike<number>): number | null {

  if (bytes.length === 0) return null;

  // New firmware sends JSON telemetry.
  if (bytes[0] === 123) {
    try {
      const text = String.fromCharCode(...Array.from(bytes));
      const telemetry = JSON.parse(text);

      if (
        typeof telemetry.dist === 'number' &&
        Number.isFinite(telemetry.dist) &&
        telemetry.dist > 0 &&
        telemetry.dist < 800
      ) {
        return telemetry.dist;
      }

      return null;
    } catch {
      console.warn('Invalid JSON telemetry received.');
      return null;
    }
  }

  if (bytes.length >= 4) return bytes[2];
  if (bytes.length === 1) return bytes[0];
  return null;
}
