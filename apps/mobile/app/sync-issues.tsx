// Updates that could not sync (PRD §35.2, audit 07 A-07-001).
//
// Dead-lettered queue rows, with the reason the server gave, a Retry and a
// Discard. Before this screen they were counted by the indicator and nothing
// more: the data silently rotted.

import React, { useCallback, useEffect, useState } from 'react';
import { View, ScrollView, Pressable, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useOfflineSync } from '@/offline/sync';
import { describeSyncIssue, type SyncIssue } from '@/offline/syncIssues';
import { Button, EmptyState, Screen, SkeletonList, Txt, sheet } from '@/ui/components';
import { space, useTheme } from '@/ui/tokens';

export default function SyncIssuesScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { repository, syncNow, refreshCounts } = useOfflineSync();
  const [issues, setIssues] = useState<(SyncIssue & { title: string | null })[]>([]);
  // "Everything is synced" only once the queue has been read, and not when
  // reading it failed (LA-04 F13).
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  const load = useCallback(async () => {
    if (!repository) {
      setIssues([]);
      setStatus('ready');
      return;
    }
    try {
      const rows = await repository.getQueue().getDeadLetters();
      const reads = await repository.getLocalReads();
      const titles = new Map(reads.map((r) => [r.id, r.title]));
      setIssues(rows.map((m) => ({ ...describeSyncIssue(m), title: titles.get(m.entity_id) ?? null })));
      setStatus('ready');
    } catch {
      setStatus('failed');
    }
  }, [repository]);

  useEffect(() => {
    void load();
  }, [load]);

  const retry = async (id: string) => {
    if (!repository) return;
    try {
      await repository.getQueue().retryDeadLetter(id);
      await syncNow();
    } catch {
      Alert.alert('Couldn’t try again', 'The update is still here. Try again in a moment.');
    }
    await load();
  };

  const discard = (issue: SyncIssue) => {
    Alert.alert('Discard this update?', 'It will not be sent. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Discard',
        style: 'destructive',
        onPress: async () => {
          if (!repository) return;
          try {
            await repository.getQueue().dismissDeadLetter(issue.id);
            await refreshCounts();
          } catch {
            Alert.alert('Couldn’t discard', 'The update is still here. Try again in a moment.');
          }
          await load();
        },
      },
    ]);
  };

  return (
    <Screen>
      <View
        style={{
          paddingTop: Math.max(insets.top, space[4]),
          paddingHorizontal: space[4],
          paddingBottom: space[3],
          borderBottomWidth: 1,
          borderBottomColor: c.line,
        }}
      >
        <View style={sheet.rowBetween}>
          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}
          >
            <Ionicons name="chevron-back" size={24} color={c.ink} />
          </Pressable>
          <Txt variant="title">Couldn't sync</Txt>
          <View style={{ minWidth: 44 }} />
        </View>
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: space[4], paddingBottom: space[12] }}>
        {status === 'loading' ? (
          <SkeletonList rows={3} lead="none" style={{ paddingHorizontal: 0 }} />
        ) : status === 'failed' ? (
          <EmptyState
            title="Couldn’t read sync issues"
            subtitle="Something went wrong on this phone. Try again."
            action={<Button label="Try again" variant="secondary" onPress={() => void load()} />}
          />
        ) : issues.length === 0 ? (
          <EmptyState title="Everything is synced" subtitle="Updates you make offline are sent when you are back online." />
        ) : (
          issues.map((issue, index) => (
            <View
              key={issue.id}
              style={{
                paddingVertical: space[4],
                borderTopWidth: index ? 1 : 0,
                borderTopColor: c.line,
              }}
            >
              <View style={{ gap: space[2] }}>
                <Txt variant="micro" color="muted">
                  {issue.label}
                </Txt>
                {issue.title ? <Txt variant="title">{issue.title}</Txt> : null}
                <Txt variant="body" color="ink2">
                  {issue.reason}
                </Txt>
                <View style={[sheet.row, { gap: space[2], marginTop: space[1], flexWrap: 'wrap' }]}>
                  {issue.canRetry ? (
                    <Button label="Try again" size="sm" variant="secondary" onPress={() => void retry(issue.id)} />
                  ) : null}
                  <Button label="Discard" size="sm" variant="tertiary" onPress={() => discard(issue)} />
                </View>
              </View>
            </View>
          ))
        )}
      </ScrollView>
    </Screen>
  );
}
