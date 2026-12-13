// Tab 3 — Discover & Search (PRD §6.21, §6.22, design.md §10, SL-40).
//
// Features:
// - 250ms debounced live search
// - Barcode scan shortcut leading to camera scanner
// - Tabs: Books / Authors / Curated Lists
// - Persistent recent searches (up to 10 recents, tap to search, clear all)
// - Format & sort filter chips
// - Curated shelf browsing when query is empty

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  FlatList,
  Pressable,
  TextInput,
  View,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api, type Work, type Shelf } from '@/lib/api';
import type { AuthorSearchResult } from '@flyleaf/api-client';
import { addRecent, latestOnly } from '@/lib/searchState';
import { loadRecents, saveRecents } from '@/lib/recentsStore';
import { useSession } from '@/lib/session';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import { useGuestShelf } from '@/lib/guest';
import { useActionGate } from '@/ui/ActionGate';
import { AddToShelfSheet, type AddToShelfWork } from '@/ui/AddToShelfSheet';
import { budgetTracker } from '@/lib/budgetTracker';
import { Button, Chip, Cover, EmptyState, Screen, SegmentedControl, Txt, sheet, SkeletonList } from '@/ui/components';
import { cover, fontFamilies, space, radius, useTheme } from '@/ui/tokens';
import { workHref } from '@/lib/workPreview';


/** A book in the empty-search "Popular on Flyleaf" row: real catalog works only. */
type PopularBook = { id: string; title: string; author: string | null; cover_id: number | null };

export default function DiscoverScreen() {
  const insets = useSafeAreaInsets();
  // Large text needs a wider tile, or titles break mid-word under the cover.
  const { fontScale } = useWindowDimensions();
  const tileCover = fontScale >= 1.3 ? 'l' : 'm';
  const router = useRouter();
  const c = useTheme();
  const { user } = useSession();
  const { promptAuth } = useActionGate();
  const { isSaved } = useGuestShelf();

  const [q, setQ] = useState('');
  const [results, setResults] = useState<Work[]>([]);
  // "Did you mean …?" (PRD §14.7, AC-7): only when the catalog found nothing.
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [shelfResults, setShelfResults] = useState<Shelf[]>([]);
  const [shelfLoading, setShelfLoading] = useState(false);
  const [authorResults, setAuthorResults] = useState<AuthorSearchResult[]>([]);
  const [authorLoading, setAuthorLoading] = useState(false);
  const [curatedLists, setCuratedLists] = useState<Shelf[]>([]);
  const [popularBooks, setPopularBooks] = useState<PopularBook[]>([]);
  const [curatedListsLoading, setCuratedListsLoading] = useState(false);
  // A failed search or list load is not "no results" (LA-04, PRD §6.22).
  const [searchFailed, setSearchFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  const [searchRetry, setSearchRetry] = useState(0);
  const [curatedFailed, setCuratedFailed] = useState<ReturnType<typeof stateForError> | null>(null);
  const [curatedRetry, setCuratedRetry] = useState(0);
  const [recents, setRecents] = useState<string[]>([]);
  // One guard per screen: only the latest request may set results (A-02-017).
  const [guard] = useState(latestOnly);
  // The empty-search row comes from the popular feed (the same source as Home's
  // Popular tab): distinct books people are logging now. Hidden when empty.
  useEffect(() => {
    let live = true;
    api.client
      .getFeed({ tab: 'popular', limit: 40 })
      .then((page) => {
        const seen = new Set<string>();
        const books: PopularBook[] = [];
        for (const item of page.items) {
          const w = item.work;
          if (!w || seen.has(w.id)) continue;
          seen.add(w.id);
          books.push({ id: w.id, title: w.title, author: w.author_name, cover_id: w.cover_id });
          if (books.length === 10) break;
        }
        if (live) setPopularBooks(books);
      })
      .catch(() => {
        // Offline or the feed failed: the row simply does not show.
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    void loadRecents().then(setRecents);
  }, []);
  /** Recorded when the user submits or opens a result, not on every keystroke. */
  const rememberQuery = () => {
    setRecents((prev) => {
      const next = addRecent(prev, q);
      if (next !== prev) void saveRecents(next);
      return next;
    });
  };
  const [activeTab, setActiveTab] = useState<'books' | 'authors' | 'lists'>('books');
  const [formatFilter, setFormatFilter] = useState<'all' | 'print' | 'ebook' | 'audio'>('all');
  const [shelfTargetWork, setShelfTargetWork] = useState<AddToShelfWork | null>(null);

  const handleOpenShelf = (work: Work | { id: string; title: string; author: string; cover_id?: number | null }) => {
    if (!user) {
      promptAuth({
        title: 'Sign up to create shelves',
        subtitle: 'Organize your reading with custom shelves, ranked lists, and notes.',
      });
      return;
    }
    setShelfTargetWork({
      id: work.id,
      title: work.title,
      author_name: 'author_name' in work ? work.author_name : (work as any).author,
      cover_id: work.cover_id,
    });
  };

  // Load curated community lists when Lists tab is selected
  useEffect(() => {
    if (activeTab === 'lists' && curatedLists.length === 0) {
      void (async () => {
        try {
          setCuratedListsLoading(true);
          setCuratedFailed(null);
          const res = await api.browseShelves({ sort: 'ranked', limit: 10 });
          setCuratedLists(res.shelves || []);
        } catch (err) {
          setCuratedFailed(stateForError(err));
        } finally {
          setCuratedListsLoading(false);
        }
      })();
    }
  }, [activeTab, curatedLists.length, curatedRetry]);

  // 250ms debounce per design.md & PRD §6.22
  useEffect(() => {
    const trimmed = q.trim();
    setSearchFailed(null);
    if (trimmed.length < 2) {
      setResults([]);
      setShelfResults([]);
      setAuthorResults([]);
      setLoading(false);
      setShelfLoading(false);
      setAuthorLoading(false);
      return;
    }

    if (activeTab === 'authors') {
      setAuthorLoading(true);
      const timer = setTimeout(async () => {
        const current = guard.begin();
        try {
          const found = await api.searchAuthors(trimmed);
          if (current()) setAuthorResults(found);
        } catch (err) {
          // Includes a server older than GET /search/authors (404): the
          // empty state, never an error screen. Anything else is a failure.
          if (current()) {
            setAuthorResults([]);
            const kind = stateForError(err);
            if (kind !== 'missing') setSearchFailed(kind);
          }
        } finally {
          if (current()) setAuthorLoading(false);
        }
      }, 250);

      return () => {
        clearTimeout(timer);
        guard.invalidate();
      };
    } else if (activeTab === 'lists') {
      setShelfLoading(true);
      const timer = setTimeout(async () => {
        const current = guard.begin();
        try {
          const res = await api.browseShelves({ query: trimmed, sort: 'ranked' });
          if (current()) setShelfResults(res.shelves || []);
        } catch (err) {
          if (current()) {
            setShelfResults([]);
            setSearchFailed(stateForError(err));
          }
        } finally {
          if (current()) setShelfLoading(false);
        }
      }, 250);

      return () => {
        clearTimeout(timer);
        guard.invalidate();
      };
    } else {
      setLoading(true);
      const timer = setTimeout(async () => {
        const current = guard.begin();
        try {
          const res = await api.searchWithSuggestion(trimmed);
          if (current()) {
            setResults(res.data);
            setSuggestion(res.suggestion);
          }
        } catch (err) {
          if (current()) {
            setResults([]);
            setSuggestion(null);
            setSearchFailed(stateForError(err));
          }
        } finally {
          if (current()) setLoading(false);
        }
      }, 250);

      return () => {
        clearTimeout(timer);
        guard.invalidate();
      };
    }
  }, [q, activeTab, searchRetry]);

  // A search outage keeps recent searches in reach (PRD §6.22 "cached recents + clear message", LA-04 F2).
  const searchFailedAction = (
    <View style={{ alignItems: 'center', gap: space[3] }}>
      <Button label="Try again" variant="secondary" onPress={() => setSearchRetry((n) => n + 1)} />
      {recents.filter((r) => r !== q.trim()).length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space[2] }}>
          {recents
            .filter((r) => r !== q.trim())
            .slice(0, 5)
            .map((item) => (
              <Chip
                key={item}
                label={item}
                icon="time-outline"
                selected={false}
                onPress={() => handleSelectRecent(item)}
                accessibilityLabel={`Search for ${item}`}
              />
            ))}
        </View>
      ) : null}
    </View>
  );

  const handleSelectRecent = (recentQuery: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setQ(recentQuery);
  };

  const handleClearRecents = () => {
    void Haptics.selectionAsync();
    setRecents([]);
    void saveRecents([]);
  };

  // Filter results by format if specified
  const filteredResults = results.filter((w) => {
    if (formatFilter === 'all') return true;
    if (!w.editions || w.editions.length === 0) return true;
    return w.editions.some((e) => {
      if (formatFilter === 'print') return e.format === 'paperback' || e.format === 'hardcover';
      if (formatFilter === 'ebook') return e.format === 'ebook';
      if (formatFilter === 'audio') return e.format === 'audiobook';
      return true;
    });
  });

  // §4.4 taps to shelve (D-10-2): each result row is an impression of its
  // work; leaving the screen ends them, except the row tapped open.
  const shownIds = filteredResults.map((w) => w.id);
  const shownKey = shownIds.join(',');
  const shownRef = useRef(shownIds);
  shownRef.current = shownIds;
  useEffect(() => {
    budgetTracker.searchRowsShown(shownRef.current);
  }, [shownKey]);
  useFocusEffect(
    useCallback(() => {
      budgetTracker.searchRowsShown(shownRef.current);
      return () => budgetTracker.searchLeft();
    }, []),
  );

  // A community list as a ruled row: lead cover, serif name, curator, counts.
  const renderShelfRow = (shelf: Shelf, index: number) => {
    const coverIds = (shelf.cover_ids || []).filter(
      (cid): cid is number => cid !== null,
    );
    const curatorName =
      shelf.owner?.displayName || shelf.owner?.username || 'Curator';
    return (
      <Pressable
        key={shelf.id}
        onPress={() => {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          router.push(`/shelf/${shelf.id}` as any);
        }}
        accessibilityRole="button"
        style={({ pressed }) => [
          sheet.rowTop,
          {
            paddingVertical: space[3],
            borderTopWidth: index ? 1 : 0,
            borderTopColor: c.line,
            backgroundColor: pressed ? c.surface2 : 'transparent',
          },
        ]}
      >
        {coverIds.length > 0 ? (
          <Cover coverId={coverIds[0]} title={shelf.name} size="s" />
        ) : (
          <View
            style={{
              ...cover.s,
              borderRadius: radius.xs,
              backgroundColor: c.surface2,
              borderWidth: 1,
              borderColor: c.line,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="albums-outline" size={22} color={c.muted} />
          </View>
        )}
        <View style={{ flex: 1, gap: space[1] }}>
          <View style={[sheet.rowTop, { justifyContent: 'space-between', gap: space[2] }]}>
            <Txt variant="title" numberOfLines={2} style={{ flex: 1 }}>
              {shelf.name}
            </Txt>
            {shelf.is_ranked && (
              <Txt variant="micro" color="muted" style={{ paddingTop: 2 }}>
                Ranked
              </Txt>
            )}
          </View>
          <Txt variant="caption" color="muted" numberOfLines={1}>
            by{' '}
            <Txt variant="caption" style={{ fontWeight: '500' }}>
              {curatorName}
            </Txt>
          </Txt>
          {shelf.description ? (
            <Txt variant="caption" color="ink2" numberOfLines={2}>
              {shelf.description}
            </Txt>
          ) : null}
          <View style={[sheet.row, { gap: space[3], flexWrap: 'wrap' }]}>
            <Txt variant="micro" color="muted" tabular>
              {shelf.item_count}{' '}
              {shelf.item_count === 1 ? 'book' : 'books'}
            </Txt>
            {shelf.save_count > 0 && (
              <Txt variant="micro" color="muted" tabular>
                {shelf.save_count}{' '}
                {shelf.save_count === 1 ? 'save' : 'saves'}
              </Txt>
            )}
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <Screen>
      {/* Search Header: the segmented control draws the bottom rule */}
      <View
        style={{
          paddingTop: Math.max(insets.top, space[4]),
          paddingHorizontal: space[4],
          gap: space[3],
          backgroundColor: c.ground,
        }}
      >
        <View style={[sheet.row, { justifyContent: 'space-between' }]}>
          <Txt variant="displayL">Discover</Txt>
          <Pressable
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              router.push('/scanner' as any);
            }}
            accessibilityRole="button"
            accessibilityLabel="Scan barcode"
            style={({ pressed }) => [
              sheet.row,
              {
                gap: space[1],
                minHeight: 44,
                paddingLeft: space[2],
                opacity: pressed ? 0.4 : 1,
              },
            ]}
          >
            <Ionicons name="barcode-outline" size={18} color={c.accent} />
            <Txt variant="body" color="accent" style={{ fontWeight: '500' }}>
              Scan ISBN
            </Txt>
          </Pressable>
        </View>

        {/* Search Input Bar */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: c.surface,
            borderRadius: radius.md,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: c.lineStrong,
            paddingLeft: space[3],
            minHeight: 48,
          }}
        >
          <Ionicons
            name="search-outline"
            size={18}
            color={loading ? c.accent : c.muted}
            style={{ marginRight: space[2] }}
          />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Title, author or ISBN"
            placeholderTextColor={c.muted}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            onSubmitEditing={rememberQuery}
            accessibilityLabel="Search books or authors"
            style={{
              flex: 1,
              color: c.ink,
              fontFamily: fontFamilies.uiRegular,
              fontSize: 15,
              minHeight: 44,
            }}
          />
          {q.length > 0 && (
            <Pressable
              onPress={() => setQ('')}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="close-circle-outline" size={18} color={c.muted} />
            </Pressable>
          )}
        </View>

        {/* Tab switcher: Books / Authors / Lists */}
        <SegmentedControl
          values={['books', 'authors', 'lists'] as const}
          selected={activeTab}
          onSelect={setActiveTab}
          labels={{
            books: 'Books',
            authors: 'Authors',
            lists: 'Lists',
          }}
        />
      </View>

      {/* Format filter chips when searching books, below the rule */}
      {q.trim().length >= 2 && activeTab === 'books' && (
        <View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: space[2], paddingHorizontal: space[4], paddingTop: space[3] }}
          >
            {(['all', 'print', 'ebook', 'audio'] as const).map((fmt) => (
              <Chip
                key={fmt}
                label={fmt.charAt(0).toUpperCase() + fmt.slice(1)}
                selected={formatFilter === fmt}
                onPress={() => setFormatFilter(fmt)}
              />
            ))}
          </ScrollView>
        </View>
      )}

      {/* Main Content Area */}
      {q.trim().length < 2 ? (
        // Browse State with Recents & Shelves
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            padding: space[4],
            paddingBottom: space[12],
            gap: space[8],
          }}
        >
          {/* Recents Section */}
          {recents.length > 0 && (
            <View style={{ gap: space[2] }}>
              <View style={[sheet.row, { justifyContent: 'space-between' }]}>
                <Txt variant="micro" color="muted">
                  Recent searches
                </Txt>
                <Pressable
                  onPress={handleClearRecents}
                  accessibilityRole="button"
                  accessibilityLabel="Clear recent searches"
                  style={{ minHeight: 44, justifyContent: 'center', paddingLeft: space[2] }}
                >
                  <Txt variant="caption" color="ink2">
                    Clear all
                  </Txt>
                </Pressable>
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space[2] }}>
                {recents.map((item) => (
                  <Chip
                    key={item}
                    label={item}
                    icon="time-outline"
                    selected={false}
                    onPress={() => handleSelectRecent(item)}
                    accessibilityLabel={`Search for ${item}`}
                  />
                ))}
              </View>
            </View>
          )}

          {/* Curated Community Lists or Books */}
          {activeTab === 'lists' ? (
            <View style={{ gap: space[2] }}>
              <Txt variant="displayM">Featured community lists</Txt>
              {curatedListsLoading && curatedLists.length === 0 ? (
                <SkeletonList rows={4} lead="cover" style={{ paddingHorizontal: 0 }} />
              ) : curatedFailed && curatedLists.length === 0 ? (
                <EmptyState
                  title="Couldn’t load community lists"
                  subtitle={loadErrorSubtitle(curatedFailed)}
                  action={<Button label="Try again" variant="secondary" onPress={() => setCuratedRetry((n) => n + 1)} />}
                />
              ) : curatedLists.length === 0 ? (
                <EmptyState
                  title="No community lists yet"
                  subtitle="Lists other readers make show up here. You can start one from Shelves."
                />
              ) : (
                <View>
                  {curatedLists.map((shelf, index) => renderShelfRow(shelf, index))}
                </View>
              )}
            </View>
          ) : (
            popularBooks.length > 0 ? (
              <View style={{ gap: space[3] }}>
                <Txt variant="displayM">Popular on Flyleaf</Txt>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: space[4] }}
                >
                  {popularBooks.map((book) => (
                    <Pressable
                      key={book.id}
                      onPress={() => router.push(workHref(book.id, book) as any)}
                      accessibilityRole="button"
                      accessibilityLabel={book.author ? `${book.title} by ${book.author}` : book.title}
                      style={({ pressed }) => ({ width: cover[tileCover].width, gap: space[2], opacity: pressed ? 0.7 : 1 })}
                    >
                      <Cover coverId={book.cover_id} title={book.title} size={tileCover} />
                      <View style={{ gap: 2 }}>
                        <Txt
                          variant="caption"
                          numberOfLines={2}
                          style={{ fontFamily: fontFamilies.displayMedium, fontSize: 15 }}
                        >
                          {book.title}
                        </Txt>
                        {book.author ? (
                          <Txt variant="micro" color="muted" numberOfLines={1}>
                            {book.author}
                          </Txt>
                        ) : null}
                      </View>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null
          )}
        </ScrollView>
      ) : activeTab === 'authors' ? (
        <FlatList
          contentContainerStyle={{ padding: space[4], paddingBottom: space[12] }}
          data={authorResults}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            authorLoading ? (
              <SkeletonList rows={6} lead="avatar" />
            ) : searchFailed ? (
              <EmptyState
                title="Search isn’t working right now"
                subtitle={loadErrorSubtitle(searchFailed)}
                action={searchFailedAction}
              />
            ) : (
              <EmptyState
                title={`No authors match "${q.trim()}"`}
                subtitle="Check the spelling, or try part of the name."
              />
            )
          }
          ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: c.line }} />}
          renderItem={({ item: author }) => (
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                rememberQuery();
                router.push(`/author/${author.id}` as any);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${author.name}, ${author.works_count} ${author.works_count === 1 ? 'book' : 'books'}`}
              style={[sheet.row, { minHeight: 56, paddingVertical: space[2], gap: space[3] }]}
            >
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  backgroundColor: c.surface2,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Txt variant="title" color="ink2">
                  {Array.from(author.name.trim())[0]?.toUpperCase() ?? '?'}
                </Txt>
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Txt variant="title" numberOfLines={1}>
                  {author.name}
                </Txt>
                <Txt variant="caption" color="muted" tabular>
                  {author.works_count} {author.works_count === 1 ? 'book' : 'books'}
                </Txt>
              </View>
              <Ionicons name="chevron-forward" size={18} color={c.muted} />
            </Pressable>
          )}
        />
      ) : activeTab === 'lists' ? (
        // Shelf Search Results
        <FlatList
          contentContainerStyle={{ padding: space[4], paddingBottom: space[12] }}
          data={shelfResults}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            shelfLoading ? (
              <SkeletonList rows={4} lead="cover" style={{ paddingHorizontal: 0, paddingTop: 0 }} />
            ) : searchFailed ? (
              <EmptyState
                title="Search isn’t working right now"
                subtitle={loadErrorSubtitle(searchFailed)}
                action={searchFailedAction}
              />
            ) : (
              <EmptyState
                title={`No lists found for “${q}”`}
                subtitle="Check the spelling or try other words."
              />
            )
          }
          renderItem={({ item: shelf, index }) => renderShelfRow(shelf, index)}
        />
      ) : (
        // Results State
        <FlatList
          contentContainerStyle={{ padding: space[4], paddingBottom: space[12] }}
          data={filteredResults}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            loading ? (
              <SkeletonList rows={5} lead="cover" style={{ paddingHorizontal: 0, paddingTop: 0 }} />
            ) : searchFailed ? (
              <EmptyState
                title="Search isn’t working right now"
                subtitle={loadErrorSubtitle(searchFailed)}
                action={searchFailedAction}
              />
            ) : (
              <EmptyState
                title={`No results for “${q}”`}
                subtitle="Check the spelling, or search by author or 13-digit ISBN."
                action={
                  <View style={{ alignItems: 'center', gap: space[3] }}>
                  {suggestion && (
                    <Pressable
                      onPress={() => setQ(suggestion)}
                      accessibilityRole="button"
                      accessibilityLabel={`Search for ${suggestion} instead`}
                      style={{ minHeight: 44, justifyContent: 'center' }}
                    >
                      <Txt variant="body" style={{ textAlign: 'center' }}>
                        Did you mean <Txt variant="body" color="accent" style={{ fontWeight: '500' }}>{suggestion}</Txt>?
                      </Txt>
                    </Pressable>
                  )}
                  <Button
                    label="Scan a barcode instead"
                    variant="secondary"
                    accessibilityLabel="Scan barcode instead"
                    onPress={() => router.push('/scanner' as any)}
                  />
                  </View>
                }
              />
            )
          }
          renderItem={({ item, index }) => {
            const savedLocally = isSaved(item.id);
            const isFinished = item.your_read?.status === 'finished';
            const isReading = item.your_read?.status === 'reading';

            return (
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  rememberQuery();
                  budgetTracker.searchRowOpened(item.id);
                  router.push(workHref(item.id, item) as any);
                }}
                onLongPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  handleOpenShelf(item);
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  sheet.rowTop,
                  {
                    paddingVertical: space[3],
                    borderTopWidth: index ? 1 : 0,
                    borderTopColor: c.line,
                    backgroundColor: pressed ? c.surface2 : 'transparent',
                  },
                ]}
              >
                <Cover coverId={item.cover_id} title={item.title} author={item.author_name} size="s" />
                <View style={{ flex: 1, gap: space[1] }}>
                  <View style={{ gap: 2 }}>
                    <Txt variant="title" numberOfLines={2}>
                      {item.title}
                    </Txt>
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        // The author page takes an author id (SL-43); search
                        // results carry the name only, so ask the work.
                        void api.work(item.id).then((w) => {
                          const authorId = w.authors?.[0]?.id;
                          router.push((authorId ? `/author/${authorId}` : `/work/${item.id}`) as any);
                        }).catch(() => router.push(`/work/${item.id}` as any));
                      }}
                      hitSlop={{ top: 12, bottom: 12, left: 0, right: 8 }}
                      style={{ alignSelf: 'flex-start' }}
                    >
                      <Txt variant="caption" color="ink2" numberOfLines={1}>
                        {item.author_name}
                      </Txt>
                    </Pressable>
                  </View>

                  <View style={[sheet.row, { gap: space[3], flexWrap: 'wrap' }]}>
                    <Txt variant="micro" color="muted" tabular>
                      {[item.first_publish_year, item.editions?.[0]?.format]
                        .filter(Boolean)
                        .join(' · ')}
                    </Txt>

                    {/* Reading Status label */}
                    {isFinished && (
                      <View style={styles.statusPill}>
                        <Txt variant="micro" color="ink2">
                          Finished
                        </Txt>
                      </View>
                    )}
                    {isReading && (
                      <View style={styles.statusPill}>
                        <Txt variant="micro" color="ink2">
                          Reading
                        </Txt>
                      </View>
                    )}
                    {/* AC-7 "my status if any": every status, not only finished and reading */}
                    {item.your_read && !isFinished && !isReading && (
                      <View style={styles.statusPill}>
                        <Txt variant="micro" color="ink2">
                          {({ want: 'Want to read', paused: 'Paused', dnf: 'Stopped' } as Record<string, string>)[item.your_read.status] ?? item.your_read.status}
                        </Txt>
                      </View>
                    )}
                    {savedLocally && (
                      <View style={styles.statusPill}>
                        <Ionicons name="checkmark" size={16} color={c.ink2} />
                        <Txt variant="micro" color="ink2">
                          Saved
                        </Txt>
                      </View>
                    )}
                  </View>
                </View>

                {/* Add to Shelf quick action (SH-04) */}
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    handleOpenShelf(item);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Add ${item.title} to shelf`}
                  style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Ionicons name="bookmark-outline" size={18} color={c.muted} />
                </Pressable>
              </Pressable>
            );
          }}
        />
      )}

      {/* Add-to-Shelf Sheet (SH-04) */}
      <AddToShelfSheet
        visible={Boolean(shelfTargetWork)}
        onClose={() => setShelfTargetWork(null)}
        work={shelfTargetWork}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  // Status is a label, not a coloured chip (design.md §2)
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[1],
  },
});
