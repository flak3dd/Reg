import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput, Switch, TouchableOpacity, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { colors } from '../../src/theme/colors';
import { typography } from '../../src/theme/typography';
import { getServerUrl, setServerUrl, isBiometricsLockEnabled, setBiometricsLockEnabled, clearSessionToken } from '../../src/api/auth';

export default function MoreScreen() {
  const insets = useSafeAreaInsets();
  const [url, setUrl] = useState('http://localhost:3050');
  const [faceIdLock, setFaceIdLock] = useState(true);
  const [pushEnabled, setPushEnabled] = useState(true);

  useEffect(() => {
    (async () => {
      const savedUrl = await getServerUrl();
      setUrl(savedUrl);
      const savedBio = await isBiometricsLockEnabled();
      setFaceIdLock(savedBio);
    })();
  }, []);

  const handleSaveUrl = async () => {
    await setServerUrl(url);
    Alert.alert('Saved', 'API server endpoint updated successfully.');
  };

  const handleToggleFaceId = async (val: boolean) => {
    setFaceIdLock(val);
    await setBiometricsLockEnabled(val);
  };

  const handleLogout = async () => {
    await clearSessionToken();
    router.replace('/login');
  };

  return (
    <ScrollView
      style={[styles.container, { paddingTop: insets.top }]}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 30 }]}
    >
      <View style={styles.header}>
        <Text style={typography.largeTitle}>Settings & System</Text>
        <Text style={typography.subheadline}>Node Connection & Security Configuration</Text>
      </View>

      {/* Connection Endpoint */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>BACKEND SERVER URL</Text>
        <TextInput
          style={styles.urlInput}
          value={url}
          onChangeText={setUrl}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="http://192.168.1.x:3050 or Tailscale URL"
          placeholderTextColor={colors.textMuted}
        />
        <TouchableOpacity style={styles.saveBtn} onPress={handleSaveUrl}>
          <Text style={styles.saveBtnText}>Update Server Endpoint</Text>
        </TouchableOpacity>
        <Text style={styles.fieldNote}>
          LAN cleartext triggers an in-app security notice. Tailscale HTTPS/VPN recommended.
        </Text>
      </View>

      {/* Security Preferences */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>SECURITY & ACCESS</Text>
        <View style={styles.toggleRow}>
          <View>
            <Text style={styles.toggleLabel}>Face ID Lock on Destructive Ops</Text>
            <Text style={styles.toggleSub}>Require biometric prompt before Start/Stop & Pay</Text>
          </View>
          <Switch
            value={faceIdLock}
            onValueChange={handleToggleFaceId}
            trackColor={{ false: colors.surfaceActive, true: colors.emerald }}
          />
        </View>

        <View style={[styles.toggleRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 14 }]}>
          <View>
            <Text style={styles.toggleLabel}>APNs Push Notifications</Text>
            <Text style={styles.toggleSub}>Alert on 3DS authorization & batch completion</Text>
          </View>
          <Switch
            value={pushEnabled}
            onValueChange={setPushEnabled}
            trackColor={{ false: colors.surfaceActive, true: colors.emerald }}
          />
        </View>
      </View>

      {/* System Diagnostics */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>SYSTEM INFO</Text>
        <View style={styles.infoRow}>
          <Text style={styles.infoLabel}>App Version</Text>
          <Text style={typography.monoMetric}>1.0.0 (Expo SDK 52)</Text>
        </View>
        <View style={styles.infoRow}>
          <Text style={styles.infoLabel}>Client Identifier</Text>
          <Text style={typography.monoMetric}>iphone-ops-native</Text>
        </View>
        <View style={styles.infoRow}>
          <Text style={styles.infoLabel}>Card Data Invariant</Text>
          <Text style={[typography.monoMetric, { color: colors.emerald }]}>LAST4 ONLY (ZERO PAN)</Text>
        </View>
      </View>

      {/* Logout */}
      <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
        <Text style={styles.logoutBtnText}>Log Out of Terminal</Text>
      </TouchableOpacity>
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
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    marginBottom: 16,
  },
  cardTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textMuted,
    letterSpacing: 1,
    marginBottom: 12,
  },
  urlInput: {
    backgroundColor: colors.surfaceSubtle,
    borderColor: colors.borderLight,
    borderWidth: 1,
    borderRadius: 10,
    height: 44,
    paddingHorizontal: 12,
    color: colors.text,
    fontFamily: typography.monoFamily,
    fontSize: 13,
  },
  saveBtn: {
    backgroundColor: colors.surfaceActive,
    borderRadius: 10,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 10,
  },
  saveBtnText: {
    color: colors.text,
    fontWeight: '600',
    fontSize: 13,
  },
  fieldNote: {
    fontSize: 11,
    color: colors.textMuted,
    marginTop: 8,
    lineHeight: 16,
  },
  toggleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  toggleLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.text,
  },
  toggleSub: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 2,
    maxWidth: 240,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
  },
  infoLabel: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  logoutBtn: {
    backgroundColor: colors.roseBg,
    borderColor: colors.rose,
    borderWidth: 1,
    borderRadius: 12,
    height: 48,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 8,
  },
  logoutBtnText: {
    color: colors.rose,
    fontWeight: '700',
    fontSize: 14,
  },
});
