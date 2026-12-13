// Review Composer Modal Screen (SL-63, PRD §6.27, §10.6).
//
// Governed by:
//   1. Local draft autosaved every 3 seconds to expo-secure-store and restored on mount.
//   2. Spoiler toggle with optional "spoilers after page N".
//   3. Visibility selector (Public · Followers · Private).
//   4. Soft character limit warning at 5,000, hard cap at 10,000.
//   5. Post error never loses text — inline retry and draft preserved.
//   6. Independent Heart affection and Half-star Rating row.

import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  ScrollView,
  Pressable,
  TextInput,
  KeyboardAvoidingView,
  Alert,
  } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { requestMilestoneCheck } from '@/lib/milestones';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import * as Haptics from 'expo-haptics';
import { api, type Work } from '@/lib/api';
import { useDatabase } from '@/offline/db';
import { OfflineRepository } from '@/offline/repository';
import { useSession } from '@/lib/session';
import type { LocalRead } from '@/offline/schema';
import { budgetTracker } from '@/lib/budgetTracker';
import { buildReviewPayload, canReview } from '@/lib/reviewPayload';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import { Button, Cover, Heart, Screen, SegmentedControl, Stars, Txt, sheet, Toggle } from '@/ui/components';
import { radius, space, type, useTheme } from '@/ui/tokens';

export default function ReviewComposerScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const db = useDatabase();
  const { user } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>(); // read_id or work_id

  const [read, setRead] = useState<LocalRead | null>(null);
  const [work, setWork] = useState<Work | null>(null);
  const [loading, setLoading] = useState(true);

  // Form State
  const [body, setBody] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  const [hearted, setHearted] = useState(false);
  const [hasSpoilers, setHasSpoilers] = useState(false);
  const [spoilerAfterPage, setSpoilerAfterPage] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'followers' | 'private'>('public');
  const [submitting, setSubmitting] = useState(false);
  const [draftSavedToast, setDraftSavedToast] = useState(false);
  // The read the review belongs to (local or from the book page), and whether
  // it already has a live review this screen is editing (audit 09).
  const [readId, setReadId] = useState<string | null>(null);
  const [readStatus, setReadStatus] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  // The book or the published review could not be loaded: without them this
  // screen cannot tell a new review from an edit, so posting would replace a
  // published review with whatever is in the box. Post waits (LA-04 F6).
  const [prefillFailed, setPrefillFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  const [prefillAttempt, setPrefillAttempt] = useState(0);
  // A failed post says so on the screen, beside Post (PRD §6.27 "inline retry").
  const [postError, setPostError] = useState<string | null>(null);
  // Rating and heart are sent only when touched here, so a screen that could
  // not load them never overwrites the read's values with blanks.
  const [ratingTouched, setRatingTouched] = useState(false);
  const [heartTouched, setHeartTouched] = useState(false);
  const submittingRef = useRef(false);
  const bodyRef = useRef(body);
  bodyRef.current = body;

  const draftKey = `review_draft_${id}`;
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // §4.4 Finish & review budget tracking
  useEffect(() => {
    if (id) {
      budgetTracker.startFinishFlow(id);
    }
    return () => {
      if (!submittingRef.current && id) {
        budgetTracker.recordFinishAbandoned(id, {
          stage: bodyRef.current.trim().length > 0 ? 'review' : 'rating',
        });
      }
    };
  }, [id]);

  // 1. Load book & read info
  useEffect(() => {
    let mounted = true;
    async function loadData() {
      setPrefillFailed(null);
      // Remember the first failure; the rest of the prefill still runs.
      let failure: ReturnType<typeof stateForError> | null = null;
      const failed = (err: unknown) => {
        failure ??= stateForError(err);
        return null;
      };
      try {
        let found: LocalRead | undefined;
        if (db && id && user) {
          const repo = new OfflineRepository(db, user.id);
          const reads = await repo.getLocalReads();
          found = reads.find((r) => r.id === id || r.work_id === id);
          if (found && mounted) {
            setRead(found);
            setReadId(found.id);
            setReadStatus(found.status);
            if (found.rating) setRating(found.rating);
            if (found.hearted) setHearted(true);
          }
        }

        // Book metadata, and the read and live review the server knows. `id`
        // may be a read id, so ask for the read's work, not for `id`.
        let existingReviewId: string | null = null;
        if (id) {
          const w = await api.work(found?.work_id ?? id).catch(failed);
          if (w && mounted) {
            setWork(w);
            if (!found && w.your_read) {
              setReadId(w.your_read.id);
              setReadStatus(w.your_read.status);
              if (w.your_read.rating) setRating(w.your_read.rating);
              if (w.your_read.hearted) setHearted(true);
            }
            if (w.your_read && (!found || w.your_read.id === found.id)) existingReviewId = w.your_read.review_id ?? null;
          }
        }

        // Editing: start from the published review, so its visibility and
        // spoiler settings are kept rather than reset to the defaults.
        if (existingReviewId) {
          const existing = await api.client.getReview(existingReviewId).catch(failed);
          if (existing && mounted) {
            setEditing(true);
            setBody(existing.body);
            setHasSpoilers(existing.has_spoilers);
            setSpoilerAfterPage(existing.spoiler_after_page != null ? String(existing.spoiler_after_page) : '');
            setVisibility(existing.visibility);
          }
        }

        // Restore draft from secure store (PRD §6.27, §10.6). A draft is newer
        // than the published text, so it wins.
        try {
          const savedDraft = await SecureStore.getItemAsync(draftKey);
          if (savedDraft && mounted) {
            const parsed = JSON.parse(savedDraft);
            if (typeof parsed === 'string') {
              setBody(parsed);
            } else if (parsed && typeof parsed === 'object') {
              if (parsed.body) setBody(parsed.body);
              if (parsed.hasSpoilers !== undefined) setHasSpoilers(parsed.hasSpoilers);
              if (parsed.spoilerAfterPage) setSpoilerAfterPage(String(parsed.spoilerAfterPage));
              if (parsed.visibility) setVisibility(parsed.visibility);
              // Only what the writer changed: an untouched blank rating in a
              // draft must not clear the read's rating when it is posted.
              if (parsed.ratingTouched) {
                setRating(parsed.rating ?? null);
                setRatingTouched(true);
              }
              if (parsed.heartTouched) {
                setHearted(parsed.hearted === true);
                setHeartTouched(true);
              }
            }
          }
        } catch {
          // Ignore secure store errors
        }
      } finally {
        if (mounted) {
          setPrefillFailed(failure);
          setLoading(false);
        }
      }
    }
    loadData();
    return () => {
      mounted = false;
    };
  }, [id, db, draftKey, prefillAttempt]);

  // 2. Autosave draft every 3 seconds (PRD §6.27, §10.6)
  useEffect(() => {
    if (!body && !rating && !hearted && !hasSpoilers) return;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);

    autosaveTimer.current = setTimeout(async () => {
      try {
        const payload = JSON.stringify({
          body,
          hasSpoilers,
          spoilerAfterPage: spoilerAfterPage ? parseInt(spoilerAfterPage, 10) : null,
          visibility,
          rating,
          hearted,
          ratingTouched,
          heartTouched,
        });
        await SecureStore.setItemAsync(draftKey, payload);
        setDraftSavedToast(true);
        setTimeout(() => setDraftSavedToast(false), 1500);
      } catch {
        // Ignore autosave failure
      }
    }, 3000);

    return () => {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    };
  }, [body, hasSpoilers, spoilerAfterPage, visibility, rating, hearted, ratingTouched, heartTouched, draftKey]);

  // 3. Post review handler
  const handlePost = async () => {
    const trimmed = body.trim();
    if (!trimmed) {
      Alert.alert('Review needed', 'Please write a few thoughts before posting.');
      return;
    }
    if ([...trimmed].length > 10000) {
      Alert.alert('Too long', 'Reviews are capped at 10,000 characters.');
      return;
    }
    // A review belongs to a started read (PRD §10.2; A-09-026). With none,
    // posting used to send the book's id as a read id: queued, refused (404)
    // on replay, draft gone. A want-list read is refused by the server (422).
    if (!readId || !canReview(readStatus)) {
      Alert.alert('Log this book first', 'Reviews belong to a reading of the book. Mark it as reading or read, then write your review. Your draft is kept.');
      return;
    }

    if (loading || prefillFailed) return;

    setSubmitting(true);
    setPostError(null);
    try {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      const targetReadId = readId;
      const reviewPayload = buildReviewPayload({
        body, hasSpoilers, spoilerAfterPage, visibility, rating, ratingTouched, hearted, heartTouched,
      });

      if (db && user) {
        // Save via offline repository with persistent mutation queue replay
        const repo = new OfflineRepository(db, user.id);
        await repo.saveReview(targetReadId, reviewPayload);
      } else {
        await api.client.createReview(targetReadId, reviewPayload);
      }

      // Clear draft on successful post
      await SecureStore.deleteItemAsync(draftKey).catch(() => {});

      submittingRef.current = true;
      budgetTracker.recordFinishCompleted(targetReadId, {
        hadRating: rating != null,
        hadReview: trimmed.length > 0,
        hearted,
        format: read?.format_override,
        pageCount: read?.page_count,
      });

      // ST-10: the first review is a moment, once it has synced.
      requestMilestoneCheck();
      router.back();
    } catch (err) {
      setPostError(`Couldn’t post your review. Your draft is kept. ${loadErrorSubtitle(stateForError(err))}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    if (body.trim().length > 0) {
      Alert.alert(
        'Save draft?',
        'Your draft is saved and will be restored when you come back.',
        [
          { text: 'Discard', style: 'destructive', onPress: async () => {
            await SecureStore.deleteItemAsync(draftKey).catch(() => {});
            router.back();
          }},
          { text: 'Keep draft and exit', onPress: () => router.back() },
          { text: 'Continue writing', style: 'cancel' },
        ],
      );
    } else {
      router.back();
    }
  };

  const charCount = [...body].length;
  const isWarning = charCount >= 5000;
  const isOver = charCount > 10000;

  const displayTitle = read?.title ?? work?.title ?? 'Review';
  const displayAuthor = read?.author_name ?? work?.author_name ?? '';
  const displayCoverId = read?.cover_id ?? work?.cover_id;

  return (
    <Screen>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior="padding"
      >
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
            onPress={handleCancel}
            accessibilityRole="button"
            accessibilityLabel="Close composer"
            style={{ minHeight: 44, minWidth: 64, justifyContent: 'center' }}
          >
            <Txt variant="body" color="ink2">
              Cancel
            </Txt>
          </Pressable>

          <View style={{ alignItems: 'center', flexShrink: 1 }}>
            <Txt variant="title" numberOfLines={1}>
              {editing ? 'Edit review' : 'Write a review'}
            </Txt>
            {draftSavedToast && (
              <Txt variant="micro" color="accent">
                Draft autosaved
              </Txt>
            )}
          </View>

          <Button
            label="Post"
            variant="primary"
            size="sm"
            onPress={handlePost}
            loading={submitting}
            disabled={submitting || loading || prefillFailed !== null || body.trim().length === 0 || isOver}
          />
        </View>

        <ScrollView
          contentContainerStyle={{
            padding: space[4],
            gap: space[4],
            paddingBottom: space[12],
          }}
          keyboardShouldPersistTaps="handled"
        >
          {/* 1. Book Context Strip: a ruled row, not a card */}
          <View
            style={[
              sheet.row,
              {
                gap: space[3],
                paddingVertical: space[3],
                borderTopWidth: 1,
                borderBottomWidth: 1,
                borderColor: c.line,
              },
            ]}
          >
            <Cover
              coverId={displayCoverId}
              title={displayTitle}
              author={displayAuthor}
              size="s"
            />
            <View style={{ flex: 1, gap: space[1] }}>
              <Txt variant="title" numberOfLines={2}>
                {displayTitle}
              </Txt>
              {displayAuthor ? (
                <Txt variant="caption" color="muted">
                  {displayAuthor}
                </Txt>
              ) : null}
            </View>
          </View>

          {prefillFailed ? (
            <View style={{ gap: space[2], alignItems: 'flex-start' }}>
              <Txt variant="caption" color="critical">
                Couldn’t load this book and your review, so posting is paused. Your draft is kept. {loadErrorSubtitle(prefillFailed)}
              </Txt>
              <Button
                label="Try again"
                variant="secondary"
                size="sm"
                onPress={() => {
                  setLoading(true);
                  setPrefillAttempt((n) => n + 1);
                }}
              />
            </View>
          ) : null}

          {postError ? (
            <Txt variant="caption" color="critical">
              {postError}
            </Txt>
          ) : null}

          {!loading && !prefillFailed && (!readId || !canReview(readStatus)) && (
            <Txt variant="caption" color="critical">
              Log this book as reading or read before posting: reviews belong to a reading. Your draft is kept.
            </Txt>
          )}

          {/* 2. Rating & Heart Row (SL-60, SL-61) */}
          <View style={{ gap: space[2] }}>
            <Txt variant="micro" color="ink2">
              Rating and heart
            </Txt>
            <View style={[sheet.row, { justifyContent: 'space-between' }]}>
              <Stars
                value={rating}
                onChange={(val) => {
                  setRating(val);
                  setRatingTouched(true);
                }}
                size={32}
              />
              <Heart
                hearted={hearted}
                onToggle={() => {
                  setHearted((h) => !h);
                  setHeartTouched(true);
                }}
                size={32}
              />
            </View>
          </View>

          {/* 3. Review Body Input with character counter */}
          <View style={{ gap: space[2] }}>
            <View style={[sheet.row, { justifyContent: 'space-between' }]}>
              <Txt variant="micro" color="ink2">
                Your review
              </Txt>
              <Txt
                variant="micro"
                color={isOver ? 'critical' : isWarning ? 'accent' : 'muted'}
                tabular
              >
                {charCount.toLocaleString()} / 10,000
              </Txt>
            </View>

            <TextInput
              value={body}
              onChangeText={setBody}
              // Locked until the prefill lands, or it would overwrite what was typed.
              editable={!loading}
              placeholder="What stayed with you?"
              placeholderTextColor={c.muted}
              multiline
              textAlignVertical="top"
              style={{
                minHeight: 180,
                paddingHorizontal: space[3],
                paddingVertical: space[3],
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: c.lineStrong,
                backgroundColor: c.surface,
                ...type.bodyL,
                color: c.ink,
              }}
              accessibilityLabel="Review text body"
            />
          </View>

          {/* 4. Spoiler Gate (PRD §6.27, §10.6) */}
          <View style={{ gap: space[3], paddingTop: space[3], borderTopWidth: 1, borderTopColor: c.line }}>
            <View style={[sheet.row, { justifyContent: 'space-between' }]}>
              <View style={{ flex: 1, gap: space[1] }}>
                <Txt variant="body">Contains spoilers</Txt>
                <Txt variant="caption" color="muted">
                  Readers tap to reveal the text
                </Txt>
              </View>
              <Toggle
                value={hasSpoilers}
                onValueChange={(val) => {
                  void Haptics.selectionAsync();
                  setHasSpoilers(val);
                }}
              />
            </View>

            {hasSpoilers && (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: space[3],
                }}
              >
                <Txt variant="caption" color="muted" style={{ flex: 1 }}>
                  Spoilers start after page
                </Txt>
                <TextInput
                  value={spoilerAfterPage}
                  onChangeText={(txt) => setSpoilerAfterPage(txt.replace(/[^0-9]/g, ''))}
                  placeholder="e.g. 150"
                  placeholderTextColor={c.muted}
                  keyboardType="number-pad"
                  style={{
                    borderWidth: 1,
                    borderColor: c.lineStrong,
                    borderRadius: radius.md,
                    paddingHorizontal: space[3],
                    minHeight: 44,
                    color: c.ink,
                    width: 96,
                    textAlign: 'center',
                    backgroundColor: c.surface,
                    ...type.body,
                  }}
                />
              </View>
            )}
          </View>

          {/* 5. Visibility Selector (PRD §10.5) */}
          <View style={{ gap: space[3], paddingTop: space[3], borderTopWidth: 1, borderTopColor: c.line }}>
            <Txt variant="micro" color="ink2">
              Visibility
            </Txt>
            <SegmentedControl
              values={['public', 'followers', 'private'] as const}
              selected={visibility}
              onSelect={setVisibility}
              labels={{
                public: 'Public',
                followers: 'Followers',
                private: 'Private',
              }}
            />
            <Txt variant="caption" color="muted">
              {visibility === 'public'
                ? 'Anyone can see it on the book page and in feeds'
                : visibility === 'followers'
                ? 'Only people who follow you can see it'
                : 'Only you can see it, never in feeds or on book pages'}
            </Txt>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
