import { StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function AlertsScreen() {
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <StatusBar barStyle="light-content" />
      <Text style={styles.header} accessibilityRole="header">Alert settings</Text>
      <View style={styles.content}>
        <Text style={styles.title}>Coming soon</Text>
        <Text style={styles.body}>Sensitivity and vibration preferences will be added here.</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#10213E' },
  header: { color: '#FFFFFF', fontSize: 22, fontWeight: '600', padding: 18 },
  content: { flex: 1, backgroundColor: '#F8FAF8', borderTopLeftRadius: 24,
    borderTopRightRadius: 24, padding: 20, gap: 10 },
  title: { fontSize: 22, fontWeight: '700', color: '#10213E' },
  body: { fontSize: 17, lineHeight: 24, color: '#4A5B72' },
});
