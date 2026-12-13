// Onboarding step 1: import (LA-03, PRD §6.8, §4.1).
//
// Import comes before any manual setup: a reader who brings 800 books has a
// full app at once. The upload returns a job and the flow moves on while it
// runs; Home shows its progress banner (ImportProgressBanner). "I'll do this
// later" is always on screen and leads to the next step; Settings → Import
// stays there for later. Import history, pasting text and exports live on the
// full import screen, not here.
//
// Analytics: import_started{source}.

import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';

import { api, type ImportSource } from '@/lib/api';
import { track } from '@/lib/events';
import { IMPORT_SOURCES, formatBytes, pickedFileProblem, withoutBom } from '@/lib/importFile';
import { markStepSkipped, nextOnboardingPath } from '@/lib/onboarding';
import { Button, Chip, Screen, Txt } from '@/ui/components';
import { space, useTheme } from '@/ui/tokens';

export default function OnboardingImportScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [source, setSource] = useState<ImportSource>('goodreads');
  const [file, setFile] = useState<{ name: string; size: number; text: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);

  const next = () => router.replace(nextOnboardingPath('import') as any);

  const later = () => {
    markStepSkipped('import');
    next();
  };

  const pick = async () => {
    try {
      setPicking(true);
      // Any type: phones label CSV files inconsistently; the extension decides
      // (pickedFileProblem), as on the full import screen.
      const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) return;
      const problem = pickedFileProblem({ name: asset.name, size: asset.size });
      if (problem) {
        Alert.alert('Can’t use this file', problem);
        return;
      }
      const text = withoutBom(await new File(asset.uri).text()).trim();
      if (!text) {
        Alert.alert('This file is empty', 'Export your library again and choose the new file.');
        return;
      }
      void Haptics.selectionAsync();
      setFile({ name: asset.name, size: asset.size ?? text.length, text });
    } catch (err: any) {
      Alert.alert('Couldn’t open this file', err?.message || 'Try choosing it again.');
    } finally {
      setPicking(false);
    }
  };

  const start = async () => {
    if (!file || uploading) return;
    try {
      setUploading(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      const upload = await api.uploadFile(file.text, {
        contentType: 'text/csv',
        filename: file.name,
        onProgress: (sent, total) => setProgress(total > 0 ? Math.round((sent / total) * 100) : null),
      });
      await api.createImport({ upload_id: upload.id, source });
      track('import_started', { source });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      next();
    } catch (err: any) {
      if (err?.code === 'duplicate_import') {
        // This file is already in the library: nothing left to do here.
        next();
      } else if (err instanceof TypeError || err?.code === 'network_error') {
        Alert.alert('You are offline', 'Importing needs an internet connection. Try again when you are back online, or do it later from Settings.');
      } else {
        Alert.alert('Import failed', err?.message || 'Could not start the import. You can try again later from Settings.');
      }
    } finally {
      setUploading(false);
      setProgress(null);
    }
  };

  return (
    <Screen style={{ flex: 1, backgroundColor: c.ground }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + space[4], paddingHorizontal: space[4], paddingBottom: insets.bottom + space[12] * 2, gap: space[6] }}>
        <View style={{ gap: space[1] }}>
          <Txt variant="displayL">Bring your books</Txt>
          <Txt variant="caption" color="muted">
            Coming from another reading app? Import your library and it fills in while you finish setting up.
          </Txt>
        </View>

        <View style={{ gap: space[3] }}>
          <Txt variant="title">Import from</Txt>
          <View style={styles.sources}>
            {IMPORT_SOURCES.map((p) => (
              <Chip key={p.id} label={p.name} icon={p.icon as any} selected={source === p.id} onPress={() => setSource(p.id)} />
            ))}
          </View>
        </View>

        <View style={{ gap: space[3] }}>
          {file ? (
            <View style={{ gap: space[1] }}>
              <Txt variant="body" numberOfLines={1}>
                {file.name}
              </Txt>
              <Txt variant="caption" color="muted" tabular>
                {formatBytes(file.size)}
              </Txt>
            </View>
          ) : (
            <Txt variant="caption" color="muted">
              Your app’s export file: CSV, up to 10 MB.
            </Txt>
          )}
          <Button
            label={file ? 'Choose a different file' : picking ? 'Opening…' : 'Choose file'}
            variant={file ? 'tertiary' : 'primary'}
            loading={picking}
            disabled={picking || uploading}
            onPress={() => void pick()}
          />
          {file && (
            <Button
              label={uploading ? (progress !== null ? `Uploading ${progress}%…` : 'Uploading…') : 'Start import'}
              variant="primary"
              loading={uploading}
              disabled={uploading}
              onPress={() => void start()}
            />
          )}
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + space[3], backgroundColor: c.ground, borderTopColor: c.line }]}>
        <Button label="I’ll do this later" variant="tertiary" disabled={uploading} onPress={later} style={{ flex: 1 }} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  sources: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space[2],
  },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    paddingHorizontal: space[4],
    paddingTop: space[3],
    borderTopWidth: 1,
  },
});
