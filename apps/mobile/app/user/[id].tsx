// Public User Profile Screen (PRD §6.18, Architecture §3.3, SL-72).
//
// Displays any user's 4 favourites, stats strip, The Wall, and Diary preview with privacy enforcement.

import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  ScrollView,
  Pressable,
  StyleSheet,
  RefreshControl,
  Alert,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { api, FlyleafApiError, type GoalResponse, type Profile, type ReadingStats } from '@/lib/api';
import { deviceTimeZone, goalRingModel, streakCopy } from '@/lib/statsView';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import { GoalRing } from '@/ui/GoalRing';
import { StatStrip } from '@/ui/StatCard';
import { useSession } from '@/lib/session';
import { ReportSheet, type ReportTarget } from '@/ui/ReportSheet';
import { useActionGate } from '@/ui/ActionGate';
import { useOfflineSync } from '@/offline/sync';
import {
  Button,
  Card,
  Cover,
  EmptyState,
  Screen,
  Txt,
  sheet, SkeletonHeader, SkeletonCoverGrid} from '@/ui/components';
import { fontFamilies, space, useTheme } from '@/ui/tokens';
import { Ionicons } from '@expo/vector-icons';
import { workHref } from '@/lib/workPreview';

export default function UserProfileScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useSession();
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  const { promptAuth } = useActionGate();
  const { setFollowing } = useOfflineSync();

  const [profile, setProfile] = useState<Profile | null>(null);
  const [stats, setStats] = useState<ReadingStats | null>(null);
  const [goal, setGoal] = useState<GoalResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submittingFollow, setSubmittingFollow] = useState(false);
  // Offline or a server error is not "no longer exists" (LA-04 F10); just
  // blocked is its own state, with Unblock (D10).
  const [profileFailed, setProfileFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  const [blockedName, setBlockedName] = useState<string | null>(null);
  const [unblocking, setUnblocking] = useState(false);

  const loadProfileData = useCallback(async () => {
    if (!id) return;
    try {
      setLoading(true);
      // Counted as this viewer may count them (§17.5); days in the viewer's zone.
      const tz = deviceTimeZone();
      const [profileRes, statsRes, goalRes] = await Promise.allSettled([
        api.userProfile(id),
        api.userStats(id, undefined, tz),
        api.userGoal(id, undefined, tz),
      ]);

      if (profileRes.status === 'fulfilled') {
        setProfile(profileRes.value);
        setProfileFailed(null);
      } else {
        setProfileFailed(stateForError(profileRes.reason));
      }
      if (statsRes.status === 'fulfilled') {
        setStats(statsRes.value);
      }
      setGoal(goalRes.status === 'fulfilled' ? goalRes.value : null);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadProfileData();
  }, [loadProfileData]);

  const onRefresh = async () => {
    setRefreshing(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await loadProfileData();
    setRefreshing(false);
  };

  const handleFollowToggle = async () => {
    if (!id || !profile || profile.followStatus === 'self' || submittingFollow) return;
    if (!user) {
      promptAuth({
        title: `Sign up to follow @${profile.username}`,
        subtitle: 'Follow readers whose taste you trust and see what they read.',
      });
      return;
    }
    // Follows need no verified email (owner decision on SO-5x, 13 Oct 2026);
    // reviews and comments still do.
    try {
      setSubmittingFollow(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

      // Queued (D-07-2): the new state shows at once and is sent now if online,
      // after reconnect otherwise. A private account gets a request.
      if (profile.followStatus === 'accepted' || profile.followStatus === 'pending') {
        await setFollowing(id, false);
        setProfile((prev) =>
          prev
            ? {
                ...prev,
                followStatus: 'none',
                followerCount:
                  prev.followStatus === 'accepted'
                    ? Math.max(0, prev.followerCount - 1)
                    : prev.followerCount,
              }
            : null,
        );
      } else {
        await setFollowing(id, true);
        const newStatus = profile.isPrivate ? 'pending' : 'accepted';
        setProfile((prev) =>
          prev
            ? {
                ...prev,
                followStatus: newStatus,
                followerCount:
                  newStatus === 'accepted' ? prev.followerCount + 1 : prev.followerCount,
              }
            : null,
        );
      }
    } catch (err) {
      // email_unverified (an older server) has its own prompt (VerifyEmailProvider); say so for the rest.
      if (!(err instanceof FlyleafApiError && err.code === 'email_unverified')) {
        Alert.alert('Could not update', 'We could not reach Flyleaf. Try again in a moment.');
      }
      void loadProfileData();
    } finally {
      setSubmittingFollow(false);
    }
  };

  const handleBlockUser = async () => {
    if (!id || !profile || profile.followStatus === 'self') return;
    if (!user) {
      promptAuth({ title: `Sign up to block @${profile.username}` });
      return;
    }
    Alert.alert(
      `Block @${profile.username}?`,
      "They won't be able to see your profile or content, and you won't see theirs. They will not be notified.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: async () => {
            try {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
              await api.blockUser(id);
              setBlockedName(profile.username);
              setProfile(null);
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            } catch {
              Alert.alert('Error', 'Failed to block user. Please try again.');
            }
          },
        },
      ],
    );
  };

  const handleMuteUser = async () => {
    if (!id || !profile || profile.followStatus === 'self') return;
    if (!user) {
      promptAuth({ title: `Sign up to mute @${profile.username}` });
      return;
    }
    try {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      await api.muteUser(id);
      Alert.alert('Muted', `@${profile.username} has been muted. Their activity will be hidden from your feeds.`);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {
      Alert.alert('Error', 'Failed to mute user. Please try again.');
    }
  };

  const isRestricted = profile?.isRestricted || (profile?.isPrivate && profile?.followStatus !== 'accepted' && profile?.followStatus !== 'self');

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
        <View style={[sheet.rowBetween, { gap: space[2] }]}>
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

          <Txt variant="title" numberOfLines={1} style={{ flex: 1, textAlign: 'center' }}>
            {profile?.displayName || (profile ? `@${profile.username}` : 'Reader')}
          </Txt>

          {profile && profile.followStatus !== 'self' ? (
            <Button
              label="Block"
              accessibilityLabel="Block User"
              variant="tertiary"
              size="sm"
              onPress={handleBlockUser}
              style={{ minHeight: 44 }}
            />
          ) : (
            <View style={{ minWidth: 44 }} />
          )}
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{
          padding: space[4],
          paddingBottom: insets.bottom + space[8],
          gap: space[6],
        }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.accent} />
        }
      >
        {loading && !profile ? (
          <View style={{ gap: space[4] }}>
            <SkeletonHeader style={{ padding: 0 }} />
            <SkeletonCoverGrid count={4} columns={4} style={{ padding: 0 }} />
          </View>
        ) : !profile && blockedName ? (
          <EmptyState
            title={`You blocked @${blockedName}`}
            subtitle="They can’t see your profile or content, and you won’t see theirs."
            action={
              <Button
                label="Unblock"
                variant="secondary"
                loading={unblocking}
                onPress={async () => {
                  setUnblocking(true);
                  try {
                    await api.unblockUser(id);
                    setBlockedName(null);
                    await loadProfileData();
                  } catch {
                    Alert.alert('Not unblocked', 'That change could not be saved. Try again.');
                  } finally {
                    setUnblocking(false);
                  }
                }}
              />
            }
          />
        ) : !profile && profileFailed && profileFailed !== 'missing' ? (
          <EmptyState
            title="Couldn’t load this profile"
            subtitle={loadErrorSubtitle(profileFailed)}
            action={<Button label="Try again" variant="secondary" onPress={() => void loadProfileData()} />}
          />
        ) : !profile ? (
          <EmptyState
            title="This account no longer exists"
            subtitle="It may have been deleted, or the link is out of date"
            action={
              <Button
                label="Go back"
                variant="primary"
                onPress={() => router.back()}
              />
            }
          />
        ) : (
          <>
            {/* Identity & Follow Row */}
            <View style={{ gap: space[3] }}>
              <View style={[sheet.rowTop, { gap: space[4] }]}>
                {/* Large Avatar */}
                <View
                  style={[
                    styles.avatar,
                    {
                      backgroundColor: c.surface2,
                      borderColor: c.line,
                    },
                  ]}
                >
                  <Txt variant="displayM" color="ink2">
                    {(profile.displayName || profile.username).charAt(0).toUpperCase()}
                  </Txt>
                </View>

                {/* Info */}
                <View style={{ flex: 1, gap: space[1] }}>
                  <View style={[sheet.row, { gap: space[2] }]}>
                    <View style={{ flexShrink: 1 }}>
                      <Txt variant="displayM" numberOfLines={2}>
                        {profile.displayName || profile.username}
                      </Txt>
                    </View>
                    {profile.isPrivate && (
                      <Ionicons name="lock-closed-outline" size={16} color={c.muted} accessibilityLabel="Private account" />
                    )}
                  </View>

                  <Txt variant="caption" color="muted" numberOfLines={1}>
                    @{profile.username}
                    {profile.followedBy ? ' · Follows you' : ''}
                  </Txt>
                </View>
              </View>

              {/* Counts */}
              <View style={[sheet.row, { gap: space[6], flexWrap: 'wrap' }]}>
                <Pressable
                  onPress={() => router.push(`/user/${profile.id}/followers` as any)}
                  accessibilityRole="button"
                  style={[sheet.row, { gap: space[1], minHeight: 44 }]}
                >
                  <Txt variant="body" tabular style={{ fontWeight: '500' }}>
                    {profile.followerCount}
                  </Txt>
                  <Txt variant="body" color="ink2">
                    followers
                  </Txt>
                </Pressable>
                <Pressable
                  onPress={() => router.push(`/user/${profile.id}/following` as any)}
                  accessibilityRole="button"
                  style={[sheet.row, { gap: space[1], minHeight: 44 }]}
                >
                  <Txt variant="body" tabular style={{ fontWeight: '500' }}>
                    {profile.followingCount}
                  </Txt>
                  <Txt variant="body" color="ink2">
                    following
                  </Txt>
                </Pressable>
              </View>

              {/* Bio */}
              {profile.bio && <Txt variant="body">{profile.bio}</Txt>}

              {/* One action: follow. Mute and report are quiet text actions beside it. */}
              {profile.followStatus !== 'self' && (
                <View style={[sheet.row, { gap: space[2], flexWrap: 'wrap' }]}>
                  <Button
                    label={
                      profile.followStatus === 'accepted'
                        ? 'Following'
                        : profile.followStatus === 'pending'
                          ? 'Requested'
                          : profile.isPrivate
                            ? 'Request to follow'
                            : 'Follow'
                    }
                    variant={profile.followStatus === 'none' ? 'primary' : 'secondary'}
                    onPress={handleFollowToggle}
                    disabled={submittingFollow}
                  />
                  <Button label="Mute" variant="tertiary" onPress={handleMuteUser} />
                  {user && (
                    <Button
                      label="Report profile"
                      accessibilityLabel={`Report @${profile.username}`}
                      variant="tertiary"
                      onPress={() => setReportTarget({ type: 'user', id: profile.id })}
                    />
                  )}
                </View>
              )}
            </View>

            {/* Privacy Check */}
            {isRestricted ? (
              <Card style={{ padding: space[6], alignItems: 'center', gap: space[2] }}>
                <Ionicons name="lock-closed-outline" size={24} color={c.muted} />
                <Txt variant="title">This account is private</Txt>
                <Txt variant="caption" color="muted" style={{ textAlign: 'center' }}>
                  {profile.followStatus === 'pending'
                    ? `Follow request sent to @${profile.username}. Once accepted, their reading activity will appear here.`
                    : `Follow @${profile.username} to see their favourite books, reading diary, and stats.`}
                </Txt>
              </Card>
            ) : (
              <>
                {/* 4 Defining Favourites */}
                {profile.favourites && profile.favourites.length > 0 && (
                  <Section title="Favourites">
                    <View style={styles.favouritesRow}>
                      {profile.favourites.map((fav) => (
                        <Pressable
                          key={fav.id}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            router.push(workHref(fav.id, fav) as any);
                          }}
                          style={styles.favItem}
                          accessibilityRole="button"
                          accessibilityLabel={fav.title}
                        >
                          <View style={styles.favCover}>
                            <Cover coverId={fav.cover_id} title={fav.title} size="fluid" />
                          </View>
                          <Txt
                            variant="caption"
                            numberOfLines={2}
                            style={{ fontFamily: fontFamilies.displayRegular, marginTop: space[1] }}
                          >
                            {fav.title}
                          </Txt>
                        </Pressable>
                      ))}
                    </View>
                  </Section>
                )}

                {/* Stats Strip */}
                {stats && (
                  <Section
                    title="Reading stats"
                    action={{
                      label: 'All stats',
                      onPress: () => {
                        void Haptics.selectionAsync();
                        router.push(`/stats?userId=${id}` as any);
                      },
                    }}
                  >
                    <StatStrip
                      onPress={() => {
                        void Haptics.selectionAsync();
                        router.push(`/stats?userId=${id}` as any);
                      }}
                      figures={[
                        { value: String(stats.books_count), label: stats.books_count === 1 ? 'book read' : 'books read' },
                        { value: stats.pages_count.toLocaleString(), label: 'pages tracked' },
                        {
                          value: stats.avg_rating ? stats.avg_rating.toFixed(1) : '—',
                          label: 'avg rating',
                          star: Boolean(stats.avg_rating),
                        },
                      ]}
                    />
                    {/* Streak (§8.7, never a loss) and their goal ring (§8.6), only when they have them. */}
                    {(streakCopy(stats) || goalRingModel(goal)) && (
                      <StatStrip
                        figures={
                          streakCopy(stats)
                            ? [{ value: streakCopy(stats)!.hero, label: streakCopy(stats)!.label }]
                            : []
                        }
                        trailing={goalRingModel(goal) ? <GoalRing model={goalRingModel(goal)} /> : undefined}
                      />
                    )}
                  </Section>
                )}

                {/* The Wall link */}
                <Section
                  title="The wall"
                  action={{
                    label: 'View wall',
                    onPress: () => {
                      void Haptics.selectionAsync();
                      router.push(`/wall?userId=${id}` as any);
                    },
                  }}
                >
                  <Txt variant="caption" color="muted">
                    Every cover @{profile.username} has finished
                  </Txt>
                </Section>
              </>
            )}
          </>
        )}
      </ScrollView>
      <ReportSheet target={reportTarget} onClose={() => setReportTarget(null)} />
    </Screen>
  );
}

// A section of the page: a hairline rule, then a serif heading with an optional
// quiet action. The same section the own profile uses (design.md §10, Profile).
function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: { label: string; onPress: () => void };
  children: React.ReactNode;
}) {
  const c = useTheme();
  return (
    <View style={{ gap: space[3], paddingTop: space[4], borderTopWidth: 1, borderTopColor: c.line }}>
      <View style={[sheet.rowBetween, { gap: space[3] }]}>
        <Txt variant="displayM" style={{ flexShrink: 1 }}>
          {title}
        </Txt>
        {action ? (
          <Button label={action.label} variant="tertiary" size="sm" onPress={action.onPress} style={{ minHeight: 44 }} />
        ) : null}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: {
    width: 72,
    height: 72,
    borderRadius: 36, // circle
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  favouritesRow: {
    flexDirection: 'row',
    gap: space[2],
  },
  favItem: {
    flex: 1,
  },
  favCover: {
    aspectRatio: 2 / 3,
  },
});
