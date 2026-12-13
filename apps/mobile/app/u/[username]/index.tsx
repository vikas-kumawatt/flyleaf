// Profile links: https://flyleaf.app/@username and /u/username (owner
// decision on SO-5x; +native-intent rewrites /@name to here). Resolves the
// name, current or former, through the API and replaces itself with the
// profile screen. A name the reader may not see is the same "not available"
// as a name nobody has.

import React, { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '@/lib/api';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import { Screen, Txt, Button, Card, SkeletonHeader, SkeletonList } from '@/ui/components';
import { useTheme, space } from '@/ui/tokens';

export default function UsernameLinkScreen() {
  const c = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { username } = useLocalSearchParams<{ username: string }>();
  const [error, setError] = useState<string | null>(null);
  // Only a 404 is "not available"; offline or a server error can be retried (LA-04).
  const [retryable, setRetryable] = useState<'server' | 'error' | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    if (!username) {
      setError('This link is incomplete.');
      return;
    }
    api
      .userByUsername(username)
      .then((profile) => {
        if (active) router.replace(`/user/${profile.id}` as any);
      })
      .catch((err) => {
        if (!active) return;
        const kind = stateForError(err);
        if (kind === 'missing') setError('This account could not be found');
        else {
          setRetryable(kind);
          setError(loadErrorSubtitle(kind));
        }
      });
    return () => {
      active = false;
    };
  }, [username, router, retry]);

  if (!error) {
    return (
      <Screen style={{ backgroundColor: c.ground, paddingTop: insets.top + space[3] }}>
        {/* Opening profile: the shape of the screen, not a spinner (design.md §5) */}
        <SkeletonHeader lead="avatar" />
        <SkeletonList rows={4} lead="cover" />
      </Screen>
    );
  }

  return (
    <Screen style={[styles.center, { backgroundColor: c.ground, padding: space[4] }]}>
      <Card style={styles.card}>
        <Txt variant="title" style={{ textAlign: 'center' }}>
          {retryable ? 'Couldn’t open this profile' : 'Not available'}
        </Txt>
        <Txt variant="body" color="muted" style={{ textAlign: 'center' }}>
          {error}
        </Txt>
        {retryable ? (
          <Button
            variant="secondary"
            label="Try again"
            onPress={() => {
              setRetryable(null);
              setError(null);
              setRetry((n) => n + 1);
            }}
            style={{ alignSelf: 'stretch' }}
          />
        ) : null}
        <Button variant="primary" label="Go home" onPress={() => router.replace('/' as any)} style={{ alignSelf: 'stretch' }} />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  card: { width: '100%', maxWidth: 400, padding: space[6], gap: space[3], alignItems: 'center' },
});
