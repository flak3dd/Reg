import React, { useState } from 'react';
import { View, Text, StyleSheet, TextInput, ScrollView, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '../../src/theme/colors';
import { typography } from '../../src/theme/typography';

const SOURCES = ['VIN', 'Plates', 'Checkout', 'BPoint'] as const;

export default function LogsScreen() {
  const insets = useSafeAreaInsets();
  const [selectedSource, setSelectedSource] = useState<string>('Plates');
  const [searchQuery, setSearchQuery] = useState('');

  const mockLogs = [
    { id: '1', time: '10:43:12', level: 'info', msg: 'Worker 2 dispatched query for plate 1ABC892' },
    { id: '2', time: '10:43:15', level: 'success', msg: 'Match confirmed: 1ABC892 (TOYOTA CAMRY 2021)' },
    { id: '3', time: '10:43:22', level: 'info', msg: 'BPoint session token refreshed successfully' },
    { id: '4', time: '10:42:50', level: 'warning', msg: 'Proxy node latency spike: 284ms' },
    { id: '5', time: '10:41:03', level: 'error', msg: 'Card •••• 9012 declined by issuer: Insufficient Funds' },
  ];

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Text style={typography.largeTitle}>System Logs</Text>
        <Text style={typography.subheadline}>Audit Trails & Verification Activity</Text>
      </View>

      {/* Search Input */}
      <View style={styles.searchContainer}>
        <TextInput
          style={styles.searchInput}
          placeholder="Filter logs by keyword or plate..."
          placeholderTextColor={colors.textMuted}
          value={searchQuery}
          onChangeText={setSearchQuery}
          clearButtonMode="while-editing"
        />
      </View>

      {/* Segment Filter */}
      <View style={styles.segmentedContainer}>
        {SOURCES.map((source) => (
          <TouchableOpacity
            key={source}
            style={[styles.segmentBtn, selectedSource === source && styles.segmentBtnActive]}
            onPress={() => setSelectedSource(source)}
          >
            <Text style={[styles.segmentText, selectedSource === source && styles.segmentTextActive]}>
              {source}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Export Notice */}
      <View style={styles.noticeBox}>
        <Text style={styles.noticeText}>
          🔒 Full export & database dumps are restricted to desktop console for compliance.
        </Text>
      </View>

      {/* Logs Stream */}
      <ScrollView contentContainerStyle={[styles.logsContent, { paddingBottom: insets.bottom + 20 }]}>
        {mockLogs.map((log) => (
          <View key={log.id} style={styles.logCard}>
            <View style={styles.logHeader}>
              <Text style={styles.logTime}>{log.time}</Text>
              <Text
                style={[
                  styles.logLevel,
                  log.level === 'success' && { color: colors.emerald },
                  log.level === 'warning' && { color: colors.amber },
                  log.level === 'error' && { color: colors.rose },
                ]}
              >
                {log.level.toUpperCase()}
              </Text>
            </View>
            <Text style={styles.logMsg}>{log.msg}</Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    paddingHorizontal: 16,
    marginVertical: 12,
  },
  searchContainer: {
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  searchInput: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    height: 44,
    paddingHorizontal: 14,
    color: colors.text,
    fontSize: 14,
  },
  segmentedContainer: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: 3,
    borderWidth: 1,
    borderColor: colors.border,
    marginHorizontal: 16,
    marginBottom: 12,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
    borderRadius: 9,
  },
  segmentBtnActive: {
    backgroundColor: colors.surfaceActive,
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.textSecondary,
  },
  segmentTextActive: {
    color: colors.text,
    fontWeight: '600',
  },
  noticeBox: {
    marginHorizontal: 16,
    marginBottom: 12,
    backgroundColor: colors.surfaceSubtle,
    borderRadius: 10,
    padding: 10,
  },
  noticeText: {
    fontSize: 11,
    color: colors.textSecondary,
    textAlign: 'center',
  },
  logsContent: {
    paddingHorizontal: 16,
    gap: 8,
  },
  logCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  logHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  logTime: {
    fontFamily: typography.monoFamily,
    fontSize: 11,
    color: colors.textMuted,
  },
  logLevel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
    color: colors.sky,
  },
  logMsg: {
    fontFamily: typography.monoFamily,
    fontSize: 12,
    color: colors.text,
    lineHeight: 18,
  },
});
