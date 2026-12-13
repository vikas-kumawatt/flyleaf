// IM-09: Real-time Import Progress Banner (PRD §24.2, §34.4, AC-9).
//
// Governed by: "The interface recedes; covers advance."
// Displays live import progress, polling GET /v1/imports/:id while queued or processing.
// Provides 1-tap navigation to the Unmatched Review Queue when unmatched books exist.

import React, { useEffect, useState, useRef } from 'react';
import { View, ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api, type ImportResponse } from '@/lib/api';
import { startImportPolling } from '@/lib/importPolling';
import { stateForError } from '@/lib/useRemote';
import { formatEta, importEtaSeconds, type ProgressSample } from '@/lib/homeFeed';
import { Card, Txt, ProgressBar, Button, sheet } from '@/ui/components';
import { space, useTheme } from '@/ui/tokens';

export interface ImportProgressBannerProps {
  importId: string;
  initialData?: ImportResponse;
  onComplete?: (data: ImportResponse) => void;
  onDismiss?: () => void;
}

function importStatusError(kind: ReturnType<typeof stateForError>): string {
  if (kind === 'missing') return 'This import is no longer available.';
  return kind === 'error'
    ? 'Couldn’t refresh the import status. Check your connection.'
    : 'Couldn’t refresh the import status. Trying again.';
}

export function ImportProgressBanner({
  importId,
  initialData,
  onComplete,
  onDismiss,
}: ImportProgressBannerProps) {
  const c = useTheme();
  const router = useRouter();

  const [job, setJob] = useState<ImportResponse | null>(initialData ?? null);
  // Shown, not just stored (LA-04 F1): otherwise a stale banner looks live.
  const [error, setError] = useState<ReturnType<typeof stateForError> | null>(null);
  // Progress over time, for the ETA (A-12-023: rows per second × rows left, once there are two samples).
  const [samples, setSamples] = useState<ProgressSample[]>([]);
  // The latest callback, without restarting the polling when it changes
  // (audit 12, A-12-022: an inline onComplete restarted it on every render).
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(
    () =>
      startImportPolling<ImportResponse>({
        fetch: () => api.getImport(importId),
        onUpdate: (data) => {
          setJob(data);
          setError(null);
          if (data.state === 'processing') {
            setSamples((prev) => [...prev.slice(-9), { at: Date.now(), processed: data.matched + data.unmatched }]);
          }
        },
        onDone: (data) => {
          if (data.state === 'completed') onCompleteRef.current?.(data);
        },
        onError: (err) => setError(stateForError(err)),
        // A 404: the import is gone, so stop asking every 2 seconds.
        stopOn: (err) => stateForError(err) === 'missing',
      }),
    [importId],
  );

  if (!job) {
    return (
      <Card style={styles.container}>
        <View style={sheet.row}>
          {error ? null : <ActivityIndicator size="small" color={c.muted} style={{ marginRight: space[2] }} />}
          <Txt variant="caption" color="muted">
            {error ? importStatusError(error) : 'Connecting to the import service…'}
          </Txt>
        </View>
      </Card>
    );
  }

  const isQueued = job.state === 'queued';
  const isProcessing = job.state === 'processing';
  const isCompleted = job.state === 'completed';
  const isFailed = job.state === 'failed';

  const processedCount = job.matched + job.unmatched;
  const total = Math.max(job.total_rows, processedCount);
  const progressRatio = total > 0 ? processedCount / total : 0;
  const progressPercent = Math.round(progressRatio * 100);

  const formatSource = (src: string) => {
    switch (src) {
      case 'goodreads':
        return 'Goodreads';
      case 'storygraph':
        return 'The StoryGraph';
      case 'librarything':
        return 'LibraryThing';
      case 'calibre':
        return 'Calibre';
      case 'openlibrary':
        return 'OpenLibrary';
      case 'openreads':
        return 'OpenReads';
      default:
        return src;
    }
  };

  return (
    <Card style={styles.container}>
      {/* Header Row */}
      <View style={sheet.rowBetween}>
        <View style={[sheet.row, { gap: space[2], flex: 1 }]}>
          {isProcessing || isQueued ? (
            <ActivityIndicator size="small" color={c.muted} />
          ) : isCompleted ? (
            <Ionicons name="checkmark-circle-outline" size={18} color={c.positive} />
          ) : (
            <Ionicons name="alert-circle-outline" size={18} color={c.critical} />
          )}

          <Txt variant="caption" style={{ fontWeight: '500' }}>
            {isQueued
              ? `Queued · ${formatSource(job.source)}`
              : isProcessing
              ? `Importing · ${formatSource(job.source)}`
              : isCompleted
              ? `Import complete · ${formatSource(job.source)}`
              : `Import failed`}
          </Txt>
        </View>

        {onDismiss && (
          <Pressable
            onPress={onDismiss}
            hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }}
            accessibilityRole="button"
            accessibilityLabel="Dismiss import progress"
          >
            <Ionicons name="close" size={16} color={c.muted} />
          </Pressable>
        )}
      </View>

      {/* Progress Bar (visible during processing or completed) */}
      {(isProcessing || isCompleted) && (
        <View style={{ gap: space[1], marginTop: space[2] }}>
          <ProgressBar percent={progressPercent} />
          <View style={sheet.rowBetween}>
            <Txt variant="micro" color="muted" tabular>
              {isCompleted
                ? `${total} books processed (100%)`
                : `${processedCount} of ${total} books processed (${progressPercent}%)`}
            </Txt>
            <Txt variant="micro" color="muted" tabular>
              {job.matched} matched · {job.unmatched} unmatched
            </Txt>
          </View>
          {isProcessing && (() => {
            const eta = importEtaSeconds(samples, total);
            return eta === null ? null : (
              <Txt variant="micro" color="muted">
                {formatEta(eta)}
              </Txt>
            );
          })()}
        </View>
      )}

      {/* Queued Message */}
      {isQueued && (
        <Txt variant="caption" color="muted" style={{ marginTop: space[2] }}>
          Your import is in the queue. Processing will begin shortly…
        </Txt>
      )}

      {/* Polling failed: what is shown may be out of date */}
      {error && !isCompleted && !isFailed ? (
        <Txt variant="caption" color="muted" style={{ marginTop: space[2] }}>
          {importStatusError(error)}
        </Txt>
      ) : null}

      {/* Failure Message */}
      {isFailed && (
        <Txt variant="caption" color="ink" style={{ marginTop: space[2] }}>
          {job.error || 'Import encountered an error. Please try uploading again.'}
        </Txt>
      )}

      {/* Unmatched Review CTA */}
      {job.unmatched > 0 && (
        <View style={{ marginTop: space[3], paddingTop: space[3], borderTopWidth: 1, borderTopColor: c.line }}>
          <View style={sheet.rowBetween}>
            <View style={{ flex: 1, marginRight: space[2], gap: space[1] }}>
              <Txt variant="caption" style={{ fontWeight: '500' }}>
                {job.unmatched} {job.unmatched === 1 ? 'book needs' : 'books need'} review
              </Txt>
              <Txt variant="micro" color="muted">
                Ambiguous or missing matches are never guessed.
              </Txt>
            </View>

            <Button
              label="Review"
              size="sm"
              variant="primary"
              onPress={() => {
                void Haptics.selectionAsync();
                router.push({
                  pathname: '/import/unmatched' as any,
                  params: { id: job.id },
                });
              }}
            />
          </View>
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: space[3],
  },
});
