import { MockBLEManager } from './MockBLEManager';
import { NativeBLEManager } from './NativeBLEManager';
import type { BLEManager } from './types';

const useMock = false;

export const bleManager: BLEManager = useMock
  ? new MockBLEManager()
  : new NativeBLEManager();

export type {
  BLEManager,
  ConnectionState,
  DeviceReading,
  DeviceSettings
} from './types';

