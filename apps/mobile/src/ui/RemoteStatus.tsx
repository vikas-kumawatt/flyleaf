// The non-ready states of a useRemote screen, in one place so every screen
// says the same thing (audit 08).

import React from 'react';
import { View } from 'react-native';
import { loadErrorSubtitle, type RemoteState } from '@/lib/useRemote';
import type { WorkPreview } from '@/lib/workPreview';
import { Button, Cover, EmptyState, Screen, Skeleton, SkeletonHeader, SkeletonList, Txt, sheet } from '@/ui/components';
import { space } from '@/ui/tokens';

export function RemoteStatus({
  remote,
  noun,
  onRetry,
  preview,
}: {
  remote: RemoteState<unknown>;
  /** "book", "author", "series" */
  noun: string;
  onRetry: () => void;
  /** A book's cover and title from the link that opened it, drawn while the rest loads (LA-04 F5). */
  preview?: WorkPreview | null;
}) {
  if (remote.state === 'loading') {
    // Shape-matched to the screen that will replace it (design.md §5).
    return (
      <Screen>
        <View accessible accessibilityLabel={`Loading ${noun}`} accessibilityState={{ busy: true }}>
          {noun === 'series' ? (
            <>
              <View style={[sheet.pad, { gap: space[2] }]}>
                <Skeleton width="60%" height={30} />
                <Skeleton width="30%" height={12} />
              </View>
              <SkeletonList lead="cover" rows={5} />
            </>
          ) : (
            <>
              {preview ? (
                <View style={[sheet.pad, sheet.rowTop, { gap: space[4] }]}>
                  <Cover coverId={preview.coverId} title={preview.title} author={preview.author ?? undefined} size="m" />
                  <View style={{ flex: 1, gap: space[2] }}>
                    <Txt variant="displayM" numberOfLines={3}>
                      {preview.title}
                    </Txt>
                    {preview.author ? (
                      <Txt variant="body" color="ink2" numberOfLines={1}>
                        {preview.author}
                      </Txt>
                    ) : null}
                  </View>
                </View>
              ) : (
                <SkeletonHeader lead={noun === 'book' ? 'cover' : 'avatar'} />
              )}
              <View style={[sheet.pad, { gap: space[2] }]}>
                {['100%', '94%', '88%', '60%'].map((w, i) => (
                  <Skeleton key={i} width={w as `${number}%`} height={14} />
                ))}
              </View>
            </>
          )}
        </View>
      </Screen>
    );
  }
  if (remote.state === 'missing') {
    return (
      <Screen>
        <EmptyState title={`This ${noun} isn’t available`} subtitle="It may have been removed, or the link is out of date." />
      </Screen>
    );
  }
  return (
    <Screen>
      <EmptyState
        title={`Couldn’t load this ${noun}`}
        subtitle={loadErrorSubtitle(remote.state === 'server' ? 'server' : 'error')}
        action={<Button label="Try again" variant="secondary" onPress={onRetry} />}
      />
    </Screen>
  );
}
