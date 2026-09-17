import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { colors } from '../../src/theme/colors';
import { typography } from '../../src/theme/typography';
import { mobileApi } from '../../src/api/client';
import { MobileSummary } from '../../src/api/types';

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const [refreshing, setRefreshing] = useState(false);
  const [summary, setSummary] = useState<MobileSummary | null>(null);

  const loadData = async () => {
    try {
      const data = await mobileApi.getMobileSummary();
      setSummary(data);
    } catch {
      // Fallback empty state for scaffold preview
      setSummary({
        rego: { status: 'idle', hitsCount: 0, queuedCount: 0 },
        checkout: { status: 'idle', pendingAuthorize: false, authorizedCount: 0 },
        bpoint: { status: 'idle', queueLength: 0 },
        ppsr: { status: 'idle', totalChecked: 0 },
        proxy: { enabled: true, healthy: true, latencyMs: 42 },
        attentionInbox: [],
      });
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  return (
    <ScrollView
      style={[styles.container, { paddingTop: insets.top }]}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 20 }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.emerald} />}
    >
      <View style={styles.header}>
        <Text style={typography.largeTitle}>Ops Command</Text>
        <Text style={typography.subheadline}>System Overview</Text>
      </View>

      {/* Mosaic Status Grid */}
      <View style={styles.mosaicGrid}>
        <TouchableOpacity style={styles.mosaicCard} onPress={() => router.push('/(tabs)/rego')}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Rego Worker</Text>
            <View style={[styles.statusDot, { backgroundColor: summary?.rego.status === 'running' ? colors.emerald : colors.rose }]} />
          </View>
          <Text style={typography.monoMetric}>{summary?.rego.status?.toUpperCase() || 'IDLE'}</Text>
          <Text style={typography.footnote}>{summary?.rego.hitsCount || 0} hits found</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.mosaicCard} onPress={() => router.push('/(tabs)/pay')}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Direct Checkout</Text>
            <View style={[styles.statusDot, { backgroundColor: summary?.checkout.pendingAuthorize ? colors.amber : colors.emerald }]} />
          </View>
          <Text style={typography.monoMetric}>{summary?.checkout.status?.toUpperCase() || 'IDLE'}</Text>
          <Text style={typography.footnote}>
            {summary?.checkout.pendingAuthorize ? '1 Authorize Needed' : 'Queue Empty'}
          </Text>
        </TouchableOpacity>

        <View style={styles.mosaicCard}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>BPoint</Text>
            <View style={[styles.statusDot, { backgroundColor: colors.sky }]} />
          </View>
          <Text style={typography.monoMetric}>{summary?.bpoint.status?.toUpperCase() || 'READY'}</Text>
          <Text style={typography.footnote}>{summary?.bpoint.queueLength || 0} queued</Text>
        </View>

        <View style={styles.mosaicCard}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Proxy Pool</Text>
            <View style={[styles.statusDot, { backgroundColor: summary?.proxy.healthy ? colors.emerald : colors.rose }]} />
          </View>
          <Text style={typography.monoMetric}>{summary?.proxy.healthy ? 'HEALTHY' : 'DOWN'}</Text>
          <Text style={typography.footnote}>{summary?.proxy.latencyMs || 0}ms latency</Text>
        </View>
      </View>

      {/* Attention Inbox */}
      <View style={styles.section}>
        <Text style={typography.title2}>Attention Inbox</Text>
        {(!summary?.attentionInbox || summary.attentionInbox.length === 0) ? (
          <View style={styles.emptyInbox}>
            <Text style={typography.callout}>All systems operational</Text>
            <Text style={typography.footnote}>No pending approvals or unhandled errors</Text>
          </View>
        ) : (
          summary.attentionInbox.map((item) => (
            <TouchableOpacity
              key={item.id}
              style={[
                styles.attentionItem,
                item.level === 'critical' && styles.attentionCritical,
                item.level === 'warning' && styles.attentionWarning,
              ]}
              onPress={() => item.actionRoute && router.push(item.actionRoute as any)}
            >
              <Text style={styles.attentionTitle}>{item.title}</Text>
              <Text style={styles.attentionMessage}>{item.message}</Text>
            </TouchableOpacity>
          ))
        )}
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
  mosaicGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 24,
  },
  mosaicCard: {
    width: '48%',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  cardTitle: {
    fontSize: 13,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  section: {
    marginTop: 8,
  },
  emptyInbox: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 20,
    marginTop: 12,
    alignItems: 'center',
  },
  attentionItem: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginTop: 10,
  },
  attentionWarning: {
    borderColor: colors.amber,
    backgroundColor: colors.amberBg,
  },
  attentionCritical: {
    borderColor: colors.rose,
    backgroundColor: colors.roseBg,
  },
  attentionTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
    marginBottom: 4,
  },
  attentionMessage: {
    fontSize: 13,
    color: colors.textSecondary,
  },
});
