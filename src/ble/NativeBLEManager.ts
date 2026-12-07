import { fromByteArray, toByteArray } from 'base64-js';
import { PermissionsAndroid, Platform } from 'react-native';
import type { Device, Subscription } from 'react-native-ble-plx';
import { BleManager, State } from 'react-native-ble-plx';

import {
  PATHGUARD_DISTANCE_CHARACTERISTIC_UUID,
  PATHGUARD_SERVICE_UUID,
  PATHGUARD_SETTINGS_CHARACTERISTIC_UUID,
} from './config';

import { parseTelemetry } from './parseTelemetry';

import type {
  BLEManager,
  ConnectionState,
  DeviceReading,
  DeviceSettings,
  Unsubscribe,
} from './types';

export class NativeBLEManager implements BLEManager {
  private manager = new BleManager();
  private state: ConnectionState = 'disconnected';

  private device: Device | null = null;
  private notifications: Subscription | null = null;
  private disconnectListener: Subscription | null = null;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private session = 0;

  private stateListeners = new Set<(s: ConnectionState) => void>();
  private dataListeners = new Set<(r: DeviceReading) => void>();

  getState(): ConnectionState {
    return this.state;
  }

  // Request the permissions needed to scan and connect on Android.
  private async requestPermissions(): Promise<boolean> {
    if (Platform.OS !== 'android') return false;

    if (Number(Platform.Version) >= 31) {
      const permissions = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      ]);

      return Object.values(permissions).every(
        (value) => value === PermissionsAndroid.RESULTS.GRANTED
      );
    }

    const result = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );

    return result === PermissionsAndroid.RESULTS.GRANTED;
  }

  // Search for the ESP32 using the PathGuard service UUID.
  async scan(): Promise<void> {
    if (
      this.state === 'scanning' ||
      this.state === 'connecting' ||
      this.state === 'connected'
    ) return;

    const session = ++this.session;
    this.device = null;
    this.setState('scanning');

    try {
      const allowed = await this.requestPermissions();

      if (session !== this.session) return;
      if (!allowed) throw new Error('Bluetooth permission denied.');

      const bluetoothState = await this.manager.state();

      if (session !== this.session) return;

      if (bluetoothState !== State.PoweredOn) {
        throw new Error('Bluetooth is turned off or unavailable.');
      }

      this.scanTimer = setTimeout(() => {
        if (session !== this.session) return;
        console.warn('PathGuard device not found.');
        this.disconnect();
      }, 10000);

      await this.manager.startDeviceScan(
        [PATHGUARD_SERVICE_UUID],
        null,
        (error, device) => {
          if (session !== this.session || this.state !== 'scanning') return;

          if (error) {
            console.warn('Bluetooth scan failed:', error.message);
            this.disconnect();
            return;
          }

          if (device) {
            this.device = device;

            if (this.scanTimer) clearTimeout(this.scanTimer);
            this.scanTimer = null;

            this.setState('found');
            void this.manager.stopDeviceScan().catch(console.warn);
          }
        }
      );
    } catch (error) {
      if (session !== this.session) return;
      console.warn('Could not scan:', error);
      this.disconnect();
    }
  }

  // Connect to the ESP32 and subscribe to LiDAR notifications.
  async connect(): Promise<void> {
    if (this.state !== 'found' || !this.device) return;

    const session = this.session;
    const deviceId = this.device.id;

    this.setState('connecting');

    try {
      await this.manager.stopDeviceScan();

      if (session !== this.session) return;

      const connected = await this.manager.connectToDevice(deviceId, {
        timeout: 10000,
        requestMTU: 185,
      });

      console.log('Negotiated BLE MTU:', connected.mtu);

      if (session !== this.session) return;

      this.device = connected;

      this.disconnectListener = this.manager.onDeviceDisconnected(
        deviceId,
        () => {
          if (session === this.session) this.disconnect();
        }
      );

      this.device =
        await connected.discoverAllServicesAndCharacteristics();

      if (session !== this.session) return;

      const characteristics = await this.device.characteristicsForService(
        PATHGUARD_SERVICE_UUID
      );

      if (session !== this.session) return;

      const distance = characteristics.find(
        (c) => c.uuid.toLowerCase() ===
          PATHGUARD_DISTANCE_CHARACTERISTIC_UUID.toLowerCase()
      );

      if (!distance?.isNotifiable && !distance?.isIndicatable) {
        throw new Error('Distance notifications are unavailable.');
      }

      this.notifications = this.device.monitorCharacteristicForService(
        PATHGUARD_SERVICE_UUID,
        PATHGUARD_DISTANCE_CHARACTERISTIC_UUID,
        (error, characteristic) => {
          if (session !== this.session) return;

          if (error) {
            console.warn('Telemetry error:', error.message);
            this.disconnect();
            return;
          }

          if (!characteristic?.value) return;

          const bytes = toByteArray(characteristic.value);
          const telemetry = parseTelemetry(bytes);
          
          console.log('BLE packet length:', bytes.length);
          console.log('BLE payload:', String.fromCharCode(...bytes));
          console.log('Received distance (cm):', telemetry?.dist ?? null);
          console.log('Received at:', new Date().toISOString());

          if (!telemetry) return;

          const reading: DeviceReading = {
            ...telemetry,
            batteryPercent: null,
            timestamp: Date.now(),
          };

          this.dataListeners.forEach((listener) => listener(reading));
        }
      );

      this.setState('connected');
    } catch (error) {
      if (session !== this.session) return;
      console.warn('Could not connect:', error);
      this.disconnect();
    }
  }

  // Stop scanning and remove the existing Bluetooth connection.
  disconnect(): void {
    ++this.session;

    const device = this.device;
    const previousState = this.state;

    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;

    this.notifications?.remove();
    this.disconnectListener?.remove();

    this.notifications = null;
    this.disconnectListener = null;
    this.device = null;

    if (previousState === 'scanning') {
      void this.manager.stopDeviceScan().catch(console.warn);
    }

    if (
      device &&
      (previousState === 'connected' || previousState === 'connecting')
    ) {
      void this.manager.cancelDeviceConnection(device.id)
        .catch(() => undefined);
    }

    this.setState('disconnected');
  }

  // Send the sensitivity setting as a single byte.
  async sendSettings(settings: DeviceSettings): Promise<void> {
    if (this.state !== 'connected' || !this.device) {
      throw new Error('Device is not connected.');
    }

    if (
      !Number.isInteger(settings.sensitivity) ||
      settings.sensitivity < 1 ||
      settings.sensitivity > 10
    ) {
      throw new Error('Invalid sensitivity.');
    }

    const value = fromByteArray(
      new Uint8Array([settings.sensitivity])
    );

    await this.device.writeCharacteristicWithResponseForService(
      PATHGUARD_SERVICE_UUID,
      PATHGUARD_SETTINGS_CHARACTERISTIC_UUID,
      value
    );
  }

  // Send the flashlight mode as a single byte.
  async setFlashlight(enabled: boolean): Promise<void> {
    if (this.state !== 'connected' || !this.device) {
      throw new Error('Device is not connected.');
    }

    const value = fromByteArray(new Uint8Array([enabled ? 201 : 200]));

    await this.device.writeCharacteristicWithResponseForService(
      PATHGUARD_SERVICE_UUID,
      PATHGUARD_SETTINGS_CHARACTERISTIC_UUID,
      value
    );
  }

  onStateChange(listener: (s: ConnectionState) => void): Unsubscribe {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onData(listener: (r: DeviceReading) => void): Unsubscribe {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  private setState(next: ConnectionState): void {
    this.state = next;
    this.stateListeners.forEach((listener) => listener(next));
  }
}
