// Blocked Users Settings Screen (PRD §6.42, PRD §4078, SO-03).
//
// Allows account owners to inspect their blocked users list and unblock with 1-tap.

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
import { api, type BlockedUserItem } from '@/lib/api';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import {
  Button,
  EmptyState,
  Screen,
  Txt,
  sheet, SkeletonList} from '@/ui/components';
import { radius, space, useTheme } from '@/ui/tokens';
import { Ionicons } from '@expo/vector-icons';

export default function BlockedUsersScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [blocks, setBlocks] = useState<BlockedUserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [processingId, setProcessingId] = useState<string | null>(null);

  const fetchBlocks = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.getBlockedUsers();
      setBlocks(res.blocks);
      setLoadFailed(null);
    } catch (err) {
      // Network errors keep the list as it was; the error state below offers a retry when it is empty.
      setLoadFailed(stateForError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBlocks();
  }, [fetchBlocks]);

  const onRefresh = async () => {
    setRefreshing(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await fetchBlocks();
    setRefreshing(false);
  };

  const handleUnblock = async (blockedUserId: string, username: string) => {
    Alert.alert(
      'Unblock account',
      `Are you sure you want to unblock @${username}? They will be able to see your public content and request to follow you again.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unblock',
          style: 'destructive',
          onPress: async () => {
            try {
              setProcessingId(blockedUserId);
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              await api.unblockUser(blockedUserId);
              setBlocks((prev) => prev.filter((b) => b.id !== blockedUserId));
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            } catch {
              Alert.alert('Error', 'Failed to unblock user. Please try again.');
            } finally {
              setProcessingId(null);
            }
          },
        },
      ],
    );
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
          borderBottomWidth: 1,
          borderBottomColor: c.line,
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
            Blocked accounts
          </Txt>

          <View style={{ minWidth: 44 }} />
        </View>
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
        {loading && blocks.length === 0 ? (
          <SkeletonList lead="avatar" style={{ paddingHorizontal: 0, paddingTop: 0 }} />
        ) : blocks.length === 0 && loadFailed ? (
          <EmptyState
            title="Could not load blocked accounts"
            subtitle={loadErrorSubtitle(loadFailed)}
            action={<Button label="Try again" variant="primary" onPress={() => void fetchBlocks()} />}
          />
        ) : blocks.length === 0 ? (
          <EmptyState
            title="No blocked accounts"
            subtitle="Accounts you block will appear here. Blocked users cannot see your profile, content, or activity."
          />
        ) : (
          <View>
            {blocks.map((item, index) => {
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

                  {/* Unblock Action */}
                  <Button
                    label="Unblock"
                    loading={isBusy}
                    variant="outline"
                    size="sm"
                    disabled={isBusy}
                    onPress={() => handleUnblock(item.id, item.username)}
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
