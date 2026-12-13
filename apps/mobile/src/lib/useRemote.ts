// Loading, not-found and error states for a screen that shows one server
// resource (audit 08). The book, author and series screens used to swallow
// every error and show "Loading…" for ever, including for a 404.

import { useCallback, useEffect, useState } from 'react';
import { FlyleafApiError } from '@flyleaf/api-client';

export type RemoteState<T> =
  | { state: 'loading' }
  | { state: 'missing' }
  /** The server answered with an error: not the reader's connection. */
  | { state: 'server' }
  /** No answer at all: offline, or the request never arrived. */
  | { state: 'error' }
  | { state: 'ready'; data: T };

/**
 * A 404 means the thing does not exist (or is not visible): say so, and offer
 * no retry. Any other status is the server's failure, not the connection's,
 * so the screen must not tell the reader to check their network.
 */
export function stateForError(err: unknown): 'missing' | 'server' | 'error' {
  if (err instanceof FlyleafApiError && err.status !== undefined) {
    return err.status === 404 ? 'missing' : 'server';
  }
  return 'error';
}

/**
 * What a failed load says under its title (LA-04), the same words on every
 * screen. A 404 on a list is the server's answer too, so only "no answer at
 * all" tells the reader to check their connection.
 */
export function loadErrorSubtitle(kind: 'missing' | 'server' | 'error'): string {
  return kind === 'error'
    ? 'Check your connection and try again.'
    : 'Something went wrong on our side. Try again in a moment.';
}

export function useRemote<T>(load: (() => Promise<T>) | null, deps: unknown[]) {
  const [value, setValue] = useState<RemoteState<T>>({ state: 'loading' });

  const run = useCallback(async () => {
    if (!load) return;
    try {
      const data = await load();
      setValue({ state: 'ready', data });
    } catch (err) {
      setValue({ state: stateForError(err) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    setValue({ state: 'loading' });
    void run();
  }, [run]);

  return {
    ...value,
    /** Try again after an error, or refresh after a write. */
    reload: run,
    /** Replace the data locally (an optimistic update). */
    set: (data: T) => setValue({ state: 'ready', data }),
  };
}
