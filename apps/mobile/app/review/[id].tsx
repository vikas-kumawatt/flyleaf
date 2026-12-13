// Review Detail Screen (SL-64, PRD §6.26, §10.7).
//
// Governed by:
//   1. The review as a first-class piece of content.
//   2. Author header (avatar, username, date).
//   3. Book context strip (cover, title, author, tap to navigate).
//   4. Star rating and Heart affection.
//   5. Spoiler protection gate: hidden behind tap-to-reveal.
//   6. Like (idempotent POST/DELETE on the read, SO-21) and comments link (SO-22).
//   7. Share sheet.

import React, { useState, useEffect } from 'react';
import {
  View,
  ScrollView,
  Pressable,
  Share,
  Alert,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api, type Review } from '@/lib/api';
import { useSession } from '@/lib/session';
import { stateForError } from '@/lib/useRemote';
import { RemoteStatus } from '@/ui/RemoteStatus';
import { ReportSheet, type ReportTarget } from '@/ui/ReportSheet';
import { useActionGate } from '@/ui/ActionGate';
import { useOfflineSync } from '@/offline/sync';
import { Button, Cover, EmptyState, Screen, Stars, Txt, sheet, Skeleton } from '@/ui/components';
import { radius, space, useTheme } from '@/ui/tokens';

export default function ReviewDetailScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useSession();
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  const { promptAuth } = useActionGate();
  const { setLiked: setQueuedLike } = useOfflineSync();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [review, setReview] = useState<Review | null>(null);
  const [loading, setLoading] = useState(true);
  // Inline, not an Alert: a 404 says the review is gone, anything else can be retried (LA-04).
  const [failed, setFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  const [retry, setRetry] = useState(0);
  const [spoilerRevealed, setSpoilerRevealed] = useState(false);
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(0);
  const [liking, setLiking] = useState(false);

  useEffect(() => {
    let mounted = true;
    async function loadReview() {
      if (!id) {
        setFailed('missing');
        setLoading(false);
        return;
      }
      setFailed(null);
      try {
        const data = await api.client.getReview(id);
        if (mounted && data) {
          setReview(data);
          setLiked(data.viewer_has_liked);
          setLikeCount(data.like_count);
        }
      } catch (err) {
        if (mounted) setFailed(stateForError(err));
      } finally {
        if (mounted) setLoading(false);
      }
    }
    loadReview();
    return () => {
      mounted = false;
    };
  }, [id, retry]);

  const handleToggleLike = async () => {
    if (!review) return;
    if (!user) {
      promptAuth({
        title: 'Sign up to like reviews',
        subtitle: 'Join Flyleaf to like reviews and connect with readers.',
      });
      return;
    }
    if (liking) return;

    setLiking(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    // Optimistic update
    const nextLiked = !liked;
    const nextCount = nextLiked ? likeCount + 1 : Math.max(0, likeCount - 1);
    setLiked(nextLiked);
    setLikeCount(nextCount);

    try {
      // Queued (D-07-2): the optimistic state stands; a refusal shows on Couldn't sync.
      await setQueuedLike(review.read_id, nextLiked);
    } catch {
      // Revert on failure
      setLiked(!nextLiked);
      setLikeCount(likeCount);
    } finally {
      setLiking(false);
    }
  };

  const handleShare = async () => {
    if (!review) return;
    try {
      await Share.share({
        message: `Review of ${review.work_title ?? 'Book'} by ${review.author.username} on Flyleaf:\n\n"${review.body.slice(0, 200)}…"`,
      });
    } catch {
      // User cancelled
    }
  };

  const handleDelete = () => {
    if (!review) return;
    Alert.alert('Delete review?', 'Your review, its likes and comments will be removed.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.client.deleteReview(review.id);
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            router.back();
          } catch (err: any) {
            Alert.alert('Not deleted', err?.message || 'The review could not be deleted. Try again.');
          }
        },
      },
    ]);
  };

  // A deleted review is a tombstone, in the PRD's words (§6.26, LA-04 D4).
  if (!loading && !review && failed === 'missing') {
    return (
      <Screen>
        <EmptyState
          title="This review was removed"
          action={<Button label="Go back" variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />}
        />
      </Screen>
    );
  }

  if (!loading && !review && failed) {
    return (
      <RemoteStatus
        remote={{ state: failed }}
        noun="review"
        onRetry={() => {
          setLoading(true);
          setRetry((n) => n + 1);
        }}
      />
    );
  }

  if (loading || !review) {
    return (
      <Screen>
        <View
          accessible
          accessibilityLabel="Loading review"
          accessibilityState={{ busy: true }}
          style={[sheet.pad, { paddingTop: insets.top + space[6], gap: space[4] }]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[3] }}>
            <Skeleton width={40} height={40} borderRadius={20} />
            <View style={{ flex: 1, gap: space[2] }}>
              <Skeleton width="45%" height={14} />
              <Skeleton width="30%" height={12} />
            </View>
          </View>
          <Skeleton width="60%" height={24} />
          {['100%', '96%', '92%', '98%', '64%'].map((w, i) => (
            <Skeleton key={i} width={w as `${number}%`} height={16} />
          ))}
        </View>
      </Screen>
    );
  }

  const isAuthor = user && user.id === review.user_id;
  const isSpoiled = review.has_spoilers && !spoilerRevealed;

  return (
    <Screen>
      {/* Header bar */}
      <View
        style={{
          paddingTop: Math.max(insets.top, space[4]),
          paddingHorizontal: space[4],
          paddingBottom: space[3],
          borderBottomWidth: 1,
          borderBottomColor: c.line,
          backgroundColor: c.ground,
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}
        >
          <Ionicons name="chevron-back" size={24} color={c.ink} />
        </Pressable>

        <Txt variant="title">Review</Txt>

        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable
            onPress={handleShare}
            accessibilityRole="button"
            accessibilityLabel="Share review"
            style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Ionicons name="share-outline" size={22} color={c.ink} />
          </Pressable>
          {user && !isAuthor && (
            <Pressable
              onPress={() => setReportTarget({ type: 'review', id: review.id })}
              accessibilityRole="button"
              accessibilityLabel="Report review"
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="flag-outline" size={20} color={c.ink} />
            </Pressable>
          )}
          {isAuthor && (
            <Pressable
              onPress={handleDelete}
              accessibilityRole="button"
              accessibilityLabel="Delete review"
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="trash-outline" size={20} color={c.critical} />
            </Pressable>
          )}
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{
          padding: space[4],
          gap: space[4],
          paddingBottom: space[12],
        }}
      >
        {/* 1. Author Header Strip */}
        <View style={[sheet.row, { justifyContent: 'space-between' }]}>
          <View style={[sheet.row, { gap: space[3] }]}>
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 22,
                backgroundColor: c.surface2,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 1,
                borderColor: c.line,
              }}
            >
              <Txt variant="title">
                {review.author.username.charAt(0).toUpperCase()}
              </Txt>
            </View>
            <View style={{ gap: space[1] }}>
              <Txt variant="body" style={{ fontWeight: '500' }}>
                {review.author.display_name || review.author.username}
              </Txt>
              <Txt variant="caption" color="muted">
                @{review.author.username} · {new Date(review.published_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                {review.edited_at ? ' (edited)' : ''}
              </Txt>
            </View>
          </View>
        </View>

        {/* 2. Book Context Strip (tap opens work detail): a ruled row, not a card */}
        <Pressable
          onPress={() => router.push(`/work/${review.work_id}` as any)}
          accessibilityRole="button"
          accessibilityLabel={`Go to book ${review.work_title ?? ''}`}
          style={({ pressed }) => [
            sheet.row,
            {
              gap: space[3],
              paddingVertical: space[3],
              borderTopWidth: 1,
              borderBottomWidth: 1,
              borderColor: c.line,
              backgroundColor: pressed ? c.surface2 : 'transparent',
            },
          ]}
        >
          <Cover
            coverId={review.work_cover_id}
            title={review.work_title ?? 'Book'}
            author={review.work_author ?? ''}
            size="s"
          />
          <View style={{ flex: 1, gap: space[1] }}>
            <Txt variant="title" numberOfLines={2}>
              {review.work_title ?? 'Book'}
            </Txt>
            {review.work_author ? (
              <Txt variant="caption" color="muted">
                {review.work_author}
              </Txt>
            ) : null}
          </View>
          <Ionicons name="chevron-forward" size={18} color={c.muted} />
        </Pressable>

        {/* 3. Rating & Affection Header */}
        <View style={[sheet.row, { justifyContent: 'space-between', flexWrap: 'wrap' }]}>
          <View style={[sheet.row, { gap: space[2] }]}>
            <Stars value={review.rating ?? null} size={22} />
          </View>
          {review.hearted && (
            <View style={[sheet.row, { gap: space[1] }]}>
              <Ionicons name="heart" size={16} color={c.heart} />
              <Txt variant="micro" color="muted">
                Hearted
              </Txt>
            </View>
          )}
        </View>

        {/* 4. Review Body with Spoiler Gate (PRD §6.25, §6.26) */}
        <View style={{ gap: space[3], minHeight: 120 }}>
          {isSpoiled ? (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setSpoilerRevealed(true);
              }}
              style={{
                minHeight: 44,
                paddingVertical: space[6],
                alignItems: 'center',
                justifyContent: 'center',
                gap: space[2],
              }}
              accessibilityRole="button"
              accessibilityLabel="Reveal spoiler review content"
            >
              <Ionicons name="alert-circle-outline" size={24} color={c.ink2} />
              <Txt variant="title" style={{ textAlign: 'center' }}>
                This review contains spoilers
              </Txt>
              {review.spoiler_after_page ? (
                <Txt variant="caption" color="muted">
                  Spoilers start after page {review.spoiler_after_page}
                </Txt>
              ) : null}
              <Txt variant="caption" color="accent" style={{ fontWeight: '500', marginTop: space[1] }}>
                Tap to reveal
              </Txt>
            </Pressable>
          ) : (
            <Txt variant="bodyL" color="ink">
              {review.body}
            </Txt>
          )}
        </View>

        {/* 5. Like, comments and visibility, above a rule */}
        <View
          style={[
            sheet.row,
            {
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: space[2],
              paddingTop: space[3],
              borderTopWidth: 1,
              borderTopColor: c.line,
            },
          ]}
        >
          <View style={[sheet.row, { gap: space[2], flexWrap: 'wrap' }]}>
            <Pressable
              onPress={handleToggleLike}
              accessibilityRole="button"
              accessibilityLabel={liked ? 'Unlike review' : 'Like review'}
              style={[
                sheet.row,
                {
                  paddingHorizontal: space[4],
                  minHeight: 44,
                  borderRadius: radius.pill,
                  borderWidth: 1,
                  borderColor: c.lineStrong,
                  gap: space[2],
                },
              ]}
            >
              <Ionicons name={liked ? 'heart' : 'heart-outline'} size={18} color={liked ? c.heart : c.ink2} />
              <Txt variant="caption" color="ink" style={{ fontWeight: '500' }} tabular>
                {likeCount > 0 ? likeCount.toLocaleString() : 'Like'}
              </Txt>
            </Pressable>

            <Pressable
              onPress={() => router.push(`/read/${review.read_id}/comments` as any)}
              accessibilityRole="button"
              accessibilityLabel={`Comments, ${review.comment_count ?? 0}`}
              style={[
                sheet.row,
                {
                  paddingHorizontal: space[4],
                  minHeight: 44,
                  borderRadius: radius.pill,
                  borderWidth: 1,
                  borderColor: c.lineStrong,
                  gap: space[2],
                },
              ]}
            >
              <Ionicons name="chatbubble-outline" size={18} color={c.ink2} />
              <Txt variant="caption" color="ink" style={{ fontWeight: '500' }} tabular>
                {(review.comment_count ?? 0) > 0 ? (review.comment_count ?? 0).toLocaleString() : 'Comment'}
              </Txt>
            </Pressable>
          </View>

          <Txt variant="micro" color="muted" style={{ textTransform: 'capitalize' }}>
            {review.visibility}
          </Txt>
        </View>
      </ScrollView>
      <ReportSheet target={reportTarget} onClose={() => setReportTarget(null)} />
    </Screen>
  );
}
