import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { colors } from '../../src/theme/colors';
import { typography } from '../../src/theme/typography';
import { authenticateWithBiometrics } from '../../src/api/auth';
import { mobileApi } from '../../src/api/client';

export default function RegoScreen() {
  const insets = useSafeAreaInsets();
  const [isRunning, setIsRunning] = useState(false);
  const [currentPlate, setCurrentPlate] = useState('1ABC892');
  const [hitsCount, setHitsCount] = useState(14);
  const [rate, setRate] = useState(185);

  const handleStart = async () => {
    const authed = await authenticateWithBiometrics('Authorize Rego Batch Run');
    if (!authed) {
      Alert.alert('Authentication Required', 'Biometric check failed or was cancelled.');
      return;
    }

    try {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      await mobileApi.startRego();
      setIsRunning(true);
    } catch {
      setIsRunning(true); // Scaffold fallback state
    }
  };

  const handleStop = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    try {
      await mobileApi.stopRego();
    } catch {
      // ignore
    }
    setIsRunning(false);
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 100 }]}>
        <View style={styles.header}>
          <Text style={typography.largeTitle}>Rego Engine</Text>
          <Text style={typography.subheadline}>Real-time Scraping & Plate Verification</Text>
        </View>

        {/* Live Plate Hero */}
        <View style={styles.heroCard}>
          <Text style={styles.heroLabel}>CURRENT TARGET</Text>
          <Text style={typography.plateHero}>{isRunning ? currentPlate : '--- ---'}</Text>
          <View style={styles.subphaseBadge}>
            <View style={[styles.statusDot, { backgroundColor: isRunning ? colors.emerald : colors.textMuted }]} />
            <Text style={styles.subphaseText}>{isRunning ? 'PHASE 2: VERIFYING REGISTRATION' : 'IDLE'}</Text>
          </View>
        </View>

        {/* Compact Metrics Grid */}
        <View style={styles.metricsRow}>
          <View style={styles.metricBox}>
            <Text style={styles.metricValue}>{hitsCount}</Text>
            <Text style={styles.metricLabel}>Total Hits</Text>
          </View>
          <View style={styles.metricBox}>
            <Text style={styles.metricValue}>{isRunning ? rate : 0}</Text>
            <Text style={styles.metricLabel}>Plates / Min</Text>
          </View>
          <View style={styles.metricBox}>
            <Text style={styles.metricValue}>4</Text>
            <Text style={styles.metricLabel}>Workers</Text>
          </View>
        </View>

        {/* Recent Hits List */}
        <View style={styles.section}>
          <Text style={typography.title2}>Recent Hits</Text>
          {[
            { plate: '1ABC892', time: '10:42 AM', amount: '$428.50' },
            { plate: '1XYZ904', time: '10:39 AM', amount: '$180.00' },
            { plate: '1KML331', time: '10:31 AM', amount: '$612.00' },
          ].map((hit, idx) => (
            <TouchableOpacity
              key={idx}
              style={styles.hitRow}
              onPress={() => router.push('/modal/screenshot')}
            >
              <View>
                <Text style={typography.monoMetric}>{hit.plate}</Text>
                <Text style={typography.footnote}>{hit.time}</Text>
              </View>
              <View style={styles.hitRight}>
                <Text style={styles.hitAmount}>{hit.amount}</Text>
                <Text style={styles.viewBadge}>VIEW SCREENSHOT ↗</Text>
              </View>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>

      {/* Thumb-Zone Fixed Action Bar */}
      <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        {isRunning ? (
          <TouchableOpacity style={[styles.actionBtn, styles.stopBtn]} onPress={handleStop}>
            <Text style={styles.stopBtnText}>STOP WORKER</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={[styles.actionBtn, styles.startBtn]} onPress={handleStart}>
            <Text style={styles.startBtnText}>START BATCH (FACE ID)</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingHorizontal: 16,
  },
  header: {
    marginVertical: 16,
  },
  heroCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    marginBottom: 16,
  },
  heroLabel: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 1.5,
    marginBottom: 8,
  },
  subphaseBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surfaceSubtle,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    marginTop: 14,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  subphaseText: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textSecondary,
    letterSpacing: 0.5,
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 24,
  },
  metricBox: {
    flex: 1,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    alignItems: 'center',
  },
  metricValue: {
    fontFamily: typography.monoFamily,
    fontSize: 20,
    fontWeight: '700',
    color: colors.text,
  },
  metricLabel: {
    fontSize: 11,
    color: colors.textSecondary,
    marginTop: 4,
  },
  section: {
    marginTop: 8,
  },
  hitRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginTop: 10,
  },
  hitRight: {
    alignItems: 'flex-end',
  },
  hitAmount: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.emerald,
  },
  viewBadge: {
    fontSize: 10,
    color: colors.textMuted,
    marginTop: 2,
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: colors.surface,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    paddingTop: 12,
    paddingHorizontal: 16,
  },
  actionBtn: {
    height: 52,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  startBtn: {
    backgroundColor: colors.emerald,
  },
  startBtnText: {
    color: colors.textInverse,
    fontWeight: '700',
    fontSize: 15,
    letterSpacing: 0.5,
  },
  stopBtn: {
    backgroundColor: colors.rose,
  },
  stopBtnText: {
    color: colors.text,
    fontWeight: '700',
    fontSize: 15,
    letterSpacing: 0.5,
  },
});
