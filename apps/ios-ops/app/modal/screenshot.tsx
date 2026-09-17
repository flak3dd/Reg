import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { colors } from '../../src/theme/colors';
import { typography } from '../../src/theme/typography';

export default function ScreenshotModal() {
  const insets = useSafeAreaInsets();

  const handleShare = () => {
    Alert.alert('Share Screenshot', 'Export to Camera Roll / Photos triggered.');
  };

  return (
    <View style={[styles.container, { paddingBottom: insets.bottom + 16 }]}>
      <View style={styles.dragPill} />

      <View style={styles.header}>
        <View>
          <Text style={typography.title2}>Rego Evidence</Text>
          <Text style={typography.footnote}>Plate 1ABC892 • Captured 10:42 AM</Text>
        </View>
        <TouchableOpacity style={styles.closeBtn} onPress={() => router.back()}>
          <Text style={styles.closeBtnText}>Done</Text>
        </TouchableOpacity>
      </View>

      {/* Screenshot Frame / Canvas */}
      <View style={styles.imagePlaceholder}>
        <Text style={styles.imageIcon}>📸</Text>
        <Text style={styles.imageTitle}>WA Transport Portal Evidence</Text>
        <Text style={styles.imageSubtitle}>Plate: 1ABC892 • Expiry: 14/11/2026</Text>
        <Text style={styles.imageNote}>Live snapshot captured by headless Playwright worker</Text>
      </View>

      <View style={styles.actions}>
        <TouchableOpacity style={styles.shareBtn} onPress={handleShare}>
          <Text style={styles.shareBtnText}>Save / Share to Photos</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 20,
  },
  dragPill: {
    width: 36,
    height: 5,
    backgroundColor: colors.surfaceActive,
    borderRadius: 3,
    alignSelf: 'center',
    marginTop: 10,
    marginBottom: 16,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
  },
  closeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: colors.surfaceActive,
    borderRadius: 8,
  },
  closeBtnText: {
    color: colors.text,
    fontWeight: '600',
    fontSize: 13,
  },
  imagePlaceholder: {
    flex: 1,
    backgroundColor: colors.surfaceSubtle,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  imageIcon: {
    fontSize: 48,
    marginBottom: 12,
  },
  imageTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
    marginBottom: 4,
  },
  imageSubtitle: {
    fontFamily: typography.monoFamily,
    fontSize: 13,
    color: colors.emerald,
    marginBottom: 12,
  },
  imageNote: {
    fontSize: 11,
    color: colors.textMuted,
    textAlign: 'center',
  },
  actions: {
    marginTop: 20,
  },
  shareBtn: {
    backgroundColor: colors.surfaceActive,
    height: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  shareBtnText: {
    color: colors.text,
    fontWeight: '600',
    fontSize: 14,
  },
});
