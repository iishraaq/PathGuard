import { Ionicons } from '@react-native-vector-icons/ionicons';
import { useEffect, useState } from 'react';
import { Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { bleManager, type ConnectionState } from '@/ble';
import { palette } from '@/constants/palette';

export default function ModesScreen() {
  const [connectionState, setConnectionState] = useState<ConnectionState>(
    bleManager.getState()
  );
  const [flashlightEnabled, setFlashlightEnabled] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => bleManager.onStateChange(setConnectionState), []);

  const connected = connectionState === 'connected';

  const toggleFlashlight = async () => {
    if (!connected || updating) return;

    const enabled = !flashlightEnabled;
    setUpdating(true);
    setStatus(null);

    try {
      await bleManager.setFlashlight(enabled);
      setFlashlightEnabled(enabled);
      setStatus(`Night Mode flashlight turned ${enabled ? 'on' : 'off'}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatus(`Could not update Night Mode flashlight: ${message}`);
    } finally {
      setUpdating(false);
    }
  };

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <StatusBar barStyle="light-content" />
      <Text style={styles.header} accessibilityRole="header">Operating modes</Text>
      <View style={styles.content}>
        <Text style={styles.title} accessibilityRole="header">Night Mode</Text>
        <Text style={styles.body}>
          Control the PathGuard flashlight for low-light conditions.
        </Text>

        <View style={styles.card}>
          <Pressable
            style={[styles.toggle, flashlightEnabled && styles.toggleOn, !connected && styles.disabled]}
            onPress={() => void toggleFlashlight()}
            disabled={!connected || updating}
            accessibilityRole="switch"
            accessibilityState={{
              checked: flashlightEnabled,
              disabled: !connected || updating,
            }}
            accessibilityLabel="Night Mode flashlight"
            accessibilityHint="Turns the connected PathGuard flashlight on or off."
          >
            <Ionicons
              name="flashlight-outline"
              size={24}
              color={palette.navy}
            />
            <Text style={styles.toggleText}>
              Night Mode flashlight: {flashlightEnabled ? 'On' : 'Off'}
            </Text>
          </Pressable>
          <Text style={styles.body}>
            {connected
              ? 'The flashlight setting will be sent to your connected device.'
              : 'Connect your PathGuard device to change this setting.'}
          </Text>
          {status && (
            <Text style={styles.body} accessibilityLiveRegion="polite">
              {status}
            </Text>
          )}
        </View>

        <Text style={styles.body}>
          Indoor and Outdoor presets are not available yet.
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.navy },
  header: { color: '#FFFFFF', fontSize: 22, fontWeight: '600', padding: 18 },
  content: { flex: 1, backgroundColor: '#F8FAF8', borderTopLeftRadius: 24,
    borderTopRightRadius: 24, padding: 20, gap: 12 },
  title: { fontSize: 22, fontWeight: '700', color: palette.navy },
  body: { fontSize: 16, lineHeight: 22, color: palette.muted },
  card: {
    padding: 14,
    gap: 10,
    backgroundColor: palette.card,
    borderWidth: 2,
    borderColor: palette.navy,
    borderRadius: 14,
  },
  toggle: {
    minHeight: 56,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.card,
    borderWidth: 2,
    borderColor: palette.navy,
    borderRadius: 12,
  },
  toggleOn: { backgroundColor: palette.okBg },
  toggleText: { fontSize: 17, fontWeight: '600', color: palette.navy },
  disabled: { opacity: 0.5 },
});
