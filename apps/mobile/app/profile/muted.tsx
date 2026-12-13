// Muted Settings Screen (PRD §6.42, PRD §4078, SO-04).
//
// Allows account owners to inspect muted users and muted books with 1-tap unmute actions.

import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  ScrollView,
  Pressable,
  RefreshControl,
  StyleSheet,
  Alert,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { api, type MutedUserItem, type MutedWorkItem } from '@/lib/api';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import {
  Button,
  Cover,
  EmptyState,
  Screen,
  SegmentedControl,
  Txt,
  sheet, SkeletonList} from '@/ui/components';
import { radius, space, useTheme } from '@/ui/tokens';
import { Ionicons } from '@expo/vector-icons';

export default function MutedItemsScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [activeTab, setActiveTab] = useState<'users' | 'works'>('users');
  const [mutedUsers, setMutedUsers] = useState<MutedUserItem[]>([]);
  const [mutedWorks, setMutedWorks] = useState<MutedWorkItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [processingId, setProcessingId] = useState<string | null>(null);

  const fetchMutes = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.getMutes();
      setMutedUsers(res.users);
      setMutedWorks(res.works);
      setLoadFailed(null);
    } catch (err) {
      // Network errors keep the lists as they were; the error state below offers a retry when both are empty.
      setLoadFailed(stateForError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMutes();
  }, [fetchMutes]);

  const onRefresh = async () => {
    setRefreshing(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await fetchMutes();
    setRefreshing(false);
  };

  const handleUnmuteUser = async (userId: string, username: string) => {
    try {
      setProcessingId(userId);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      await api.unmuteUser(userId);
      setMutedUsers((prev) => prev.filter((u) => u.id !== userId));
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {
      Alert.alert('Error', 'Failed to unmute user. Please try again.');
    } finally {
      setProcessingId(null);
    }
  };

  const handleUnmuteWork = async (workId: string, title: string) => {
    try {
      setProcessingId(workId);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      await api.unmuteWork(workId);
      setMutedWorks((prev) => prev.filter((w) => w.id !== workId));
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {
      Alert.alert('Error', 'Failed to unmute book. Please try again.');
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <Screen style={{ flex: 1, backgroundColor: c.ground }}>
      {/* Header */}
      <View
        style={{
          paddingTop: insets.top + space[2],
          paddingHorizontal: space[4],
          paddingBottom: space[3],
          backgroundColor: c.ground,
          gap: space[3],
        }}
      >
        <View style={sheet.rowBetween}>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              router.back();
            }}
            accessibilityRole="button"
            accessibilityLabel="Back"
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}
          >
            <Ionicons name="chevron-back" size={24} color={c.ink} />
          </Pressable>

          <Txt variant="title">
            Muted
          </Txt>

          <View style={{ minWidth: 44 }} />
        </View>

        <SegmentedControl
          options={[
            { value: 'users', label: `Users (${mutedUsers.length})` },
            { value: 'works', label: `Books (${mutedWorks.length})` },
          ]}
          value={activeTab}
          onChange={(val) => {
            void Haptics.selectionAsync();
            setActiveTab(val as 'users' | 'works');
          }}
        />
      </View>

      <ScrollView
        contentContainerStyle={{
          padding: space[4],
          paddingBottom: insets.bottom + space[8],
          gap: space[3],
        }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.accent} />
        }
      >
        {loading && mutedUsers.length === 0 && mutedWorks.length === 0 ? (
          <SkeletonList lead={activeTab === 'users' ? 'avatar' : 'cover'} style={{ paddingHorizontal: 0, paddingTop: 0 }} />
        ) : activeTab === 'users' ? (
          mutedUsers.length === 0 ? (
            loadFailed ? (
              <EmptyState
                title="Could not load muted people"
                subtitle={loadErrorSubtitle(loadFailed)}
                action={<Button label="Try again" variant="primary" onPress={() => void fetchMutes()} />}
              />
            ) : (
              <EmptyState
                title="No muted people"
                subtitle="Users you mute will be hidden from your feed without unfollowing them"
              />
            )
          ) : (
            <View>
              {mutedUsers.map((item, index) => {
                const isBusy = processingId === item.id;
                return (
                  <View
                    key={item.id}
                    style={[
                      sheet.rowBetween,
                      {
                        minHeight: 56,
                        paddingVertical: space[3],
                        borderTopWidth: index ? 1 : 0,
                        borderTopColor: c.line,
                      },
                    ]}
                  >
                    <View style={[sheet.row, { gap: space[3], flex: 1 }]}>
                      {/* Avatar */}
                      <View
                        style={[
                          styles.avatar,
                          { backgroundColor: c.surface2, borderColor: c.line },
                        ]}
                      >
                        <Txt
                          variant="title"
                          style={{ fontSize: 18, fontWeight: '500', color: c.ink2 }}
                        >
                          {(item.display_name || item.username).charAt(0).toUpperCase()}
                        </Txt>
                      </View>

                      {/* Info */}
                      <View style={{ flex: 1, gap: 2 }}>
                        <Txt variant="body" style={{ fontWeight: '500' }}>
                          {item.display_name || item.username}
                        </Txt>
                        <Txt variant="caption" color="muted">
                          @{item.username}
                        </Txt>
                      </View>
                    </View>

                    <Button
                      label="Unmute"
                      loading={isBusy}
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onPress={() => handleUnmuteUser(item.id, item.username)}
                    />
                  </View>
                );
              })}
            </View>
          )
        ) : mutedWorks.length === 0 ? (
          loadFailed ? (
            <EmptyState
              title="Could not load muted books"
              subtitle={loadErrorSubtitle(loadFailed)}
              action={<Button label="Try again" variant="primary" onPress={() => void fetchMutes()} />}
            />
          ) : (
            <EmptyState
              title="No muted books"
              subtitle="Muted books stop appearing in your activity feeds and recommendations"
            />
          )
        ) : (
          <View>
            {mutedWorks.map((item, index) => {
              const isBusy = processingId === item.id;
              return (
                <View
                  key={item.id}
                  style={[
                    sheet.rowBetween,
                    {
                      minHeight: 56,
                      paddingVertical: space[3],
                      borderTopWidth: index ? 1 : 0,
                      borderTopColor: c.line,
                    },
                  ]}
                >
                  <View style={[sheet.row, { gap: space[3], flex: 1 }]}>
                    <Cover coverId={item.cover_id} size="s" />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Txt variant="body" style={{ fontWeight: '500' }} numberOfLines={1}>
                        {item.title}
                      </Txt>
                      <Txt variant="caption" color="muted" numberOfLines={1}>
                        {item.author_name}
                      </Txt>
                    </View>
                  </View>

                  <Button
                    label="Unmute"
                    loading={isBusy}
                    variant="outline"
                    size="sm"
                    disabled={isBusy}
                    onPress={() => handleUnmuteWork(item.id, item.title)}
                  />
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  avatar: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
