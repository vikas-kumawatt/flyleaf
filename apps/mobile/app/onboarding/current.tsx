// Onboarding step 4: current read (LA-03, PRD §6.12, §4.1).
//
// "What are you reading right now?": search, one tap. The tap starts the book
// through the offline repository, the same write as Start reading on a book
// page, so it works offline and shows on the Reading tab at once. "I'm not
// reading anything right now" ends the flow too. Either way: Home.
//
// Analytics: book_started{source:onboarding}, onboarding_completed{duration_seconds, steps_skipped}.

import React, { useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import { api, type Work } from '@/lib/api';
import { track } from '@/lib/events';
import { finishOnboarding, markStepSkipped } from '@/lib/onboarding';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import { useSession } from '@/lib/session';
import { useDatabase } from '@/offline/db';
import { OfflineRepository } from '@/offline/repository';
import { Button, Cover, Screen, SkeletonList, Txt } from '@/ui/components';
import { radius, space, type, useTheme } from '@/ui/tokens';

export default function OnboardingCurrentReadScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useSession();
  const db = useDatabase();

  const [q, setQ] = useState('');
  const [results, setResults] = useState<Work[]>([]);
  const [searching, setSearching] = useState(false);
  // A failed search is not "no books match" (LA-04).
  const [failed, setFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  // Only the latest query's answer is shown; an earlier, slower one is dropped.
  const latest = useRef('');

  const finish = () => {
    const summary = finishOnboarding();
    if (summary) track('onboarding_completed', summary);
    router.replace('/');
  };

  const nothing = () => {
    markStepSkipped('current');
    finish();
  };

  const search = async (text: string) => {
    setQ(text);
    latest.current = text;
    setFailed(null);
    if (text.trim().length < 2) {
      setResults([]);
      // A request still in flight is dropped when it lands, so it cannot
      // clear this itself: the skeleton would stay (LA-04).
      setSearching(false);
      return;
    }
    setSearching(true);
    try {
      const found = await api.search(text.trim());
      if (latest.current === text) setResults(found);
    } catch (err) {
      if (latest.current === text) {
        setResults([]);
        setFailed(stateForError(err));
      }
    } finally {
      if (latest.current === text) setSearching(false);
    }
  };

  const start = async (work: Work) => {
    if (!user || !db || saving) return;
    setSaving(work.id);
    try {
      await new OfflineRepository(db, user.id).saveReadStatus(work.id, 'reading', null, null, {
        title: work.title,
        author_name: work.author_name,
        cover_id: work.cover_id,
      });
      track('book_started', { source: 'onboarding' });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      finish();
    } catch {
      Alert.alert('Could not add this book', 'Try again, or add it later from its page.');
      setSaving(null);
    }
  };

  return (
    <Screen style={{ flex: 1, backgroundColor: c.ground }}>
      <View style={{ paddingTop: insets.top + space[4], paddingHorizontal: space[4], paddingBottom: space[3], gap: space[3] }}>
        <View style={{ gap: space[1] }}>
          <Txt variant="displayL">What are you reading?</Txt>
          <Txt variant="caption" color="muted">
            Add the book you’re in the middle of and track your progress from the Reading tab.
          </Txt>
        </View>
        <View style={[styles.searchBox, { backgroundColor: c.surface, borderColor: c.lineStrong }]}>
          <Ionicons name="search" size={18} color={c.muted} />
          <TextInput
            value={q}
            onChangeText={(t) => void search(t)}
            placeholder="Title, author or series"
            placeholderTextColor={c.muted}
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Search for the book you are reading"
            style={[type.body, { flex: 1, color: c.ink, minHeight: 44 }]}
          />
        </View>
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: space[4], paddingBottom: insets.bottom + space[12] * 2 }}>
        {searching && results.length === 0 ? (
          <SkeletonList lead="cover" rows={3} style={{ paddingHorizontal: 0, paddingTop: 0 }} />
        ) : failed && q.trim().length >= 2 ? (
          <View style={{ gap: space[3], alignItems: 'flex-start' }}>
            <Txt variant="body" color="muted">
              Couldn’t search right now. {loadErrorSubtitle(failed)}
            </Txt>
            <Button label="Try again" variant="secondary" onPress={() => void search(q)} />
          </View>
        ) : q.trim().length >= 2 && results.length === 0 ? (
          <Txt variant="body" color="muted">
            No books match “{q.trim()}”.
          </Txt>
        ) : (
          results.slice(0, 10).map((w, index) => (
            <View key={w.id} style={[styles.row, { borderTopColor: c.line, borderTopWidth: index ? 1 : 0 }]}>
              <Cover coverId={w.cover_id} title={w.title} size="s" />
              <View style={{ flex: 1, gap: space[1] }}>
                <Txt variant="title" numberOfLines={2}>
                  {w.title}
                </Txt>
                <Txt variant="caption" color="muted" numberOfLines={1}>
                  {w.author_name}
                </Txt>
              </View>
              <Button
                label="Reading"
                variant="secondary"
                size="sm"
                loading={saving === w.id}
                disabled={saving !== null || !db}
                accessibilityLabel={`I'm reading ${w.title}`}
                onPress={() => void start(w)}
              />
            </View>
          ))
        )}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + space[3], backgroundColor: c.ground, borderTopColor: c.line }]}>
        <Pressable
          onPress={nothing}
          disabled={saving !== null}
          accessibilityRole="button"
          style={{ minHeight: 44, flex: 1, alignItems: 'center', justifyContent: 'center' }}
        >
          <Txt variant="body" color="ink2">
            I’m not reading anything right now
          </Txt>
        </Pressable>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    paddingHorizontal: space[3],
    borderWidth: 1,
    borderRadius: radius.md,
    minHeight: 48,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingVertical: space[3],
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
