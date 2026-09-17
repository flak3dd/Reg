import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { colors } from '../../src/theme/colors';
import { typography } from '../../src/theme/typography';
import { authenticateWithBiometrics } from '../../src/api/auth';
import { mobileApi } from '../../src/api/client';

export default function AuthorizeModal() {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(false);

  const handleApprove = async () => {
    const authed = await authenticateWithBiometrics('Authorize Gateway Payment');
    if (!authed) {
      Alert.alert('Authentication Required', 'Biometric check failed.');
      return;
    }

    setLoading(true);
    try {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      await mobileApi.authorizePayment('req-current', true);
    } catch {
      // scaffold stub
    } finally {
      setLoading(false);
      router.back();
    }
  };

  const handleReject = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    try {
      await mobileApi.authorizePayment('req-current', false);
    } catch {
      // scaffold stub
    } finally {
      router.back();
    }
  };

  return (
    <View style={[styles.container, { paddingBottom: insets.bottom + 16 }]}>
      <View style={styles.dragPill} />

      <View style={styles.content}>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>3DS / STEP-UP VERIFICATION</Text>
        </View>

        <Text style={typography.title1}>Authorize Payment</Text>
        <Text style={[typography.subheadline, { marginTop: 4, marginBottom: 20 }]}>
          A checkout worker is requesting immediate authorization for the following item:
        </Text>

        <View style={styles.detailsBox}>
          <View style={styles.row}>
            <Text style={styles.label}>Target Gateway</Text>
            <Text style={typography.monoMetric}>BPoint Confirmation</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Card Masked</Text>
            <Text style={typography.monoMetric}>•••• 4012 (VISA)</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Amount</Text>
            <Text style={[typography.monoMetric, { color: colors.emerald, fontSize: 18 }]}>$38.50 AUD</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Plate Ref</Text>
            <Text style={typography.monoMetric}>1ABC892</Text>
          </View>
        </View>

        <View style={styles.securityBanner}>
          <Text style={styles.securityText}>
            🔒 Verified: Full PAN & CVV never touch mobile memory or storage.
          </Text>
        </View>

        <View style={styles.actions}>
          <TouchableOpacity
            style={[styles.btn, styles.approveBtn]}
            onPress={handleApprove}
            disabled={loading}
          >
            <Text style={styles.approveText}>APPROVE WITH FACE ID</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.btn, styles.rejectBtn]}
            onPress={handleReject}
            disabled={loading}
          >
            <Text style={styles.rejectText}>REJECT TRANSACTION</Text>
          </TouchableOpacity>
        </View>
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
  content: {
    flex: 1,
  },
  badge: {
    alignSelf: 'flex-start',
    backgroundColor: colors.amberBg,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 8,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.amber,
    letterSpacing: 0.5,
  },
  detailsBox: {
    backgroundColor: colors.surfaceSubtle,
    borderRadius: 14,
    padding: 16,
    gap: 12,
    marginBottom: 16,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  label: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  securityBanner: {
    backgroundColor: colors.surfaceSubtle,
    borderRadius: 10,
    padding: 10,
    marginBottom: 20,
  },
  securityText: {
    fontSize: 11,
    color: colors.textMuted,
    textAlign: 'center',
  },
  actions: {
    gap: 10,
    marginTop: 'auto',
  },
  btn: {
    height: 50,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  approveBtn: {
    backgroundColor: colors.emerald,
  },
  approveText: {
    color: colors.textInverse,
    fontWeight: '700',
    fontSize: 14,
  },
  rejectBtn: {
    backgroundColor: colors.roseBg,
    borderColor: colors.rose,
    borderWidth: 1,
  },
  rejectText: {
    color: colors.rose,
    fontWeight: '700',
    fontSize: 14,
  },
});
