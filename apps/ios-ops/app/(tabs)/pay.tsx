import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { colors } from '../../src/theme/colors';
import { typography } from '../../src/theme/typography';

const SEGMENTS = ['Checkout', 'BPoint', 'Direct', 'Flow'] as const;
type SegmentType = typeof SEGMENTS[number];

export default function PayScreen() {
  const insets = useSafeAreaInsets();
  const [selectedSegment, setSelectedSegment] = useState<SegmentType>('Checkout');

  return (
    <ScrollView
      style={[styles.container, { paddingTop: insets.top }]}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 20 }]}
    >
      <View style={styles.header}>
        <Text style={typography.largeTitle}>Payment Ops</Text>
        <Text style={typography.subheadline}>Automated Processing & Gateway Controls</Text>
      </View>

      {/* Segmented Control */}
      <View style={styles.segmentedContainer}>
        {SEGMENTS.map((seg) => (
          <TouchableOpacity
            key={seg}
            style={[styles.segmentBtn, selectedSegment === seg && styles.segmentBtnActive]}
            onPress={() => setSelectedSegment(seg)}
          >
            <Text style={[styles.segmentText, selectedSegment === seg && styles.segmentTextActive]}>
              {seg}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Authorize Pending Alert Banner */}
      <TouchableOpacity
        style={styles.authorizeBanner}
        onPress={() => router.push('/modal/authorize')}
      >
        <View style={styles.bannerLeft}>
          <Text style={styles.bannerBadge}>ACTION REQUIRED</Text>
          <Text style={styles.bannerTitle}>3DS Authorize Needed</Text>
          <Text style={styles.bannerSub}>Card ending in •••• 4012 • $38.50</Text>
        </View>
        <Text style={styles.authorizeBtnText}>REVIEW ↗</Text>
      </TouchableOpacity>

      {/* Queue Status Card */}
      <View style={styles.statusCard}>
        <View style={styles.cardRow}>
          <Text style={styles.cardLabel}>Active Target</Text>
          <Text style={typography.monoMetric}>WA - BPOINT CONFIRM</Text>
        </View>
        <View style={styles.cardRow}>
          <Text style={styles.cardLabel}>Queued Tasks</Text>
          <Text style={typography.monoMetric}>3 Pending</Text>
        </View>
        <View style={styles.cardRow}>
          <Text style={styles.cardLabel}>Security Invariant</Text>
          <Text style={styles.secureBadge}>✓ LAST4 ONLY ON DEVICE</Text>
        </View>
      </View>

      {/* Recent Outcomes (Strictly Last4 Only) */}
      <View style={styles.section}>
        <Text style={typography.title2}>Recent Outcomes</Text>
        {[
          { id: '1', last4: '8821', bin: '456488', bin_info: 'CBA • Visa Credit (AU)', brand: 'VISA', status: 'APPROVED', time: '18/09/2026, 10:41 AM' },
          { id: '2', last4: '3104', bin: '559276', bin_info: 'CBA • Mastercard Debit (AU)', brand: 'MC', status: 'APPROVED', time: '18/09/2026, 10:37 AM' },
          { id: '3', last4: '9012', bin: '401200', bin_info: 'Westpac • Visa Debit (AU)', brand: 'VISA', status: 'DECLINED', time: '18/09/2026, 10:29 AM' },
        ].map((item) => (
          <View key={item.id} style={styles.outcomeRow}>
            <View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={typography.monoMetric}>•••• {item.last4} ({item.brand})</Text>
                {item.bin && (
                  <View style={{ backgroundColor: colors.skyBg, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 }}>
                    <Text style={{ color: colors.sky, fontSize: 10, fontWeight: '700' }}>BIN {item.bin}</Text>
                  </View>
                )}
              </View>
              {item.bin_info && (
                <Text style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }}>{item.bin_info}</Text>
              )}
              <Text style={typography.footnote}>{item.time} • Automated Checkout</Text>
            </View>
            <View
              style={[
                styles.outcomeBadge,
                item.status === 'APPROVED' ? styles.outcomeApproved : styles.outcomeDeclined,
              ]}
            >
              <Text
                style={[
                  styles.outcomeBadgeText,
                  item.status === 'APPROVED' ? { color: colors.emerald } : { color: colors.rose },
                ]}
              >
                {item.status}
              </Text>
            </View>
          </View>
        ))}
      </View>
    </ScrollView>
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
  segmentedContainer: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: 3,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 16,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 9,
  },
  segmentBtnActive: {
    backgroundColor: colors.surfaceActive,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.textSecondary,
  },
  segmentTextActive: {
    color: colors.text,
    fontWeight: '600',
  },
  authorizeBanner: {
    backgroundColor: colors.amberBg,
    borderColor: colors.amber,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  bannerLeft: {
    flex: 1,
  },
  bannerBadge: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.amber,
    letterSpacing: 1,
    marginBottom: 2,
  },
  bannerTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.text,
  },
  bannerSub: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 2,
  },
  authorizeBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.amber,
    paddingLeft: 8,
  },
  statusCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    gap: 12,
    marginBottom: 24,
  },
  cardRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardLabel: {
    fontSize: 14,
    color: colors.textSecondary,
  },
  secureBadge: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.emerald,
    letterSpacing: 0.5,
  },
  section: {
    marginTop: 4,
  },
  outcomeRow: {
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
  outcomeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  outcomeApproved: {
    backgroundColor: colors.emeraldBg,
  },
  outcomeDeclined: {
    backgroundColor: colors.roseBg,
  },
  outcomeBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
});
