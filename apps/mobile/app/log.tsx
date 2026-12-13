// "Log a book" modal triggered by the central FAB (+) (PRD §5.2, SL-01).
//
// Allows quick search to log a read, update progress, or scan a barcode.

import React, { useEffect, useState } from 'react';
import { View, TextInput, Pressable, FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, type Work } from '@/lib/api';
import { budgetTracker } from '@/lib/budgetTracker';
import { latestOnly } from '@/lib/searchState';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import { Button, Cover, Screen, SkeletonList, Txt, sheet } from '@/ui/components';
import { radius, space, type, useTheme } from '@/ui/tokens';

export default function LogScreen() {
  const c = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Work[]>([]);
  const [loading, setLoading] = useState(false);
  // A failed search is not "no books match" (LA-04).
  const [failed, setFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  // Only the latest query's answer is shown: a slower, earlier one is dropped (LA-04 F7).
  const [guard] = useState(latestOnly);

  // §4.4 taps to shelve (D-10-2): each result row is an impression; closing
  // the sheet ends them, except the row tapped open.
  useEffect(() => {
    budgetTracker.searchRowsShown(results.map((w) => w.id));
  }, [results]);
  useEffect(() => () => budgetTracker.searchLeft(), []);
  const open = (workId: string) => {
    budgetTracker.searchRowOpened(workId);
    router.replace(`/work/${workId}`);
  };

  const handleSearch = async (text: string) => {
    setQ(text);
    setFailed(null);
    if (text.trim().length < 2) {
      guard.invalidate();
      setResults([]);
      setLoading(false);
      return;
    }
    const current = guard.begin();
    setLoading(true);
    try {
      const found = await api.search(text);
      if (current()) setResults(found);
    } catch (err) {
      if (current()) {
        setResults([]);
        setFailed(stateForError(err));
      }
    } finally {
      if (current()) setLoading(false);
    }
  };

  return (
    <Screen>
      {/* Modal Header */}
      <View
        style={{
          paddingTop: Math.max(insets.top, space[4]),
          paddingHorizontal: space[4],
          paddingBottom: space[3],
          borderBottomWidth: 1,
          borderBottomColor: c.line,
          gap: space[3],
        }}
      >
        <View style={[sheet.row, { justifyContent: 'space-between' }]}>
          <Txt variant="displayM">Log a book</Txt>
          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Ionicons name="close" size={24} color={c.ink} />
          </Pressable>
        </View>

        {/* Quick Search Input */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: c.surface,
            borderRadius: radius.md,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: c.lineStrong,
            paddingHorizontal: space[3],
            minHeight: 48,
          }}
        >
          <Ionicons
            name="search-outline"
            size={18}
            color={c.muted}
            style={{ marginRight: space[2] }}
          />
          <TextInput
            value={q}
            onChangeText={handleSearch}
            placeholder="Title, author or ISBN"
            placeholderTextColor={c.muted}
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
            style={{ flex: 1, color: c.ink, ...type.body, minHeight: 44 }}
          />
        </View>
      </View>

      <FlatList
        contentContainerStyle={{ padding: space[4], paddingBottom: space[8] }}
        data={results}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          q.trim().length >= 2 && loading ? (
            <SkeletonList rows={5} lead="cover" style={{ paddingHorizontal: 0, paddingTop: 0 }} />
          ) : failed && q.trim().length >= 2 ? (
            <View style={{ alignItems: 'center', paddingVertical: space[8], gap: space[3] }}>
              <Txt variant="body" color="muted" style={{ textAlign: 'center' }}>
                Couldn’t search right now. {loadErrorSubtitle(failed)}
              </Txt>
              <Button label="Try again" variant="secondary" onPress={() => void handleSearch(q)} />
            </View>
          ) : (
            <View style={{ alignItems: 'center', paddingVertical: space[8], gap: space[3] }}>
              <Txt variant="body" color="muted" style={{ textAlign: 'center' }}>
                {q.trim().length < 2
                  ? 'Type a title to log progress or a finish'
                  : 'No books match that search'}
              </Txt>
            </View>
          )
        }
        renderItem={({ item, index }) => (
          <Pressable
            onPress={() => open(item.id)}
            style={({ pressed }) => [
              sheet.rowTop,
              {
                paddingVertical: space[3],
                borderTopWidth: index ? 1 : 0,
                borderTopColor: c.line,
                backgroundColor: pressed ? c.surface2 : 'transparent',
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Log ${item.title}`}
          >
            <Cover
              coverId={item.cover_id}
              title={item.title}
              author={item.author_name}
              size="s"
            />
            <View style={{ flex: 1, gap: space[1] }}>
              <Txt variant="title" numberOfLines={2}>
                {item.title}
              </Txt>
              <Txt variant="caption" color="ink2" numberOfLines={1}>
                {item.author_name}
              </Txt>
              {item.first_publish_year ? (
                <Txt variant="caption" color="muted" tabular>
                  {item.first_publish_year}
                </Txt>
              ) : null}
            </View>
            <Button
              label="Select"
              variant="secondary"
              size="sm"
              onPress={() => open(item.id)}
            />
          </Pressable>
        )}
      />
    </Screen>
  );
}
