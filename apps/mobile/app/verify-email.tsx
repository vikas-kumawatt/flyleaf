// Email verification link target (PRD §6.6; audit 04 A-04-014 → audit 07).
//
// The email links to `${APP_BASE_URL}/verify-email?token=…`; the app opens it
// as flyleaf://verify-email?token=… (and as an https App Link once the domain
// is set up, see the findings). The token is verified once, on arrival.

import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { api, FlyleafApiError } from '@/lib/api';
import { loadErrorSubtitle, stateForError } from '@/lib/useRemote';
import { useSession } from '@/lib/session';
import { Button, Screen, Skeleton, Txt, sheet } from '@/ui/components';
import { space } from '@/ui/tokens';
import { ScreenHeader } from '@/ui/ScreenHeader';

type State = 'verifying' | 'verified' | 'expired' | 'error' | 'missing';

export default function VerifyEmailScreen() {
  const router = useRouter();
  const { token } = useLocalSearchParams<{ token?: string }>();
  const { user, refreshUser } = useSession();
  const [state, setState] = useState<State>(token ? 'verifying' : 'missing');
  const [notice, setNotice] = useState<string | null>(null);
  // Offline or a server error: say which, and let the reader try again (LA-04).
  const [failure, setFailure] = useState<ReturnType<typeof stateForError>>('error');
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    setState('verifying');
    (async () => {
      try {
        await api.verifyEmail(token);
        setState('verified');
        if (user) void refreshUser().catch(() => {});
      } catch (err) {
        // 400 invalid_or_expired_token covers expired, used and unknown alike.
        setFailure(stateForError(err));
        setState(err instanceof FlyleafApiError && err.status === 400 ? 'expired' : 'error');
      }
    })();
  }, [token, user, refreshUser, attempt]);

  const sendNewLink = async () => {
    if (!user) {
      router.replace('/auth?mode=login' as any);
      return;
    }
    // A double tap sends one email, not two (LA-04 F14).
    if (sending) return;
    setSending(true);
    try {
      await api.resendVerification();
      setNotice('We sent a new link. Check your inbox.');
    } catch {
      setNotice('We could not send the email. Try again in a minute.');
    } finally {
      setSending(false);
    }
  };

  return (
    <Screen>
      <ScreenHeader title="Verify email" />
      <View style={[sheet.pad, { gap: space[4] }]}>
        {state === 'verifying' && (
          <View accessible accessibilityLabel="Verifying your email" accessibilityState={{ busy: true }} style={{ gap: space[3] }}>
            <Txt variant="displayM">Verifying your email…</Txt>
            <Skeleton width="90%" height={14} />
            <Skeleton width="60%" height={14} />
          </View>
        )}

        {state === 'verified' && (
          <>
            <Txt variant="displayM">Email verified</Txt>
            <Txt variant="body" color="ink2">
              You can now post reviews, comment and follow readers.
            </Txt>
            <Button label="Continue" variant="primary" onPress={() => router.replace('/')} />
          </>
        )}

        {(state === 'expired' || state === 'missing') && (
          <>
            <Txt variant="displayM">{state === 'expired' ? 'This link has expired' : 'This link is incomplete'}</Txt>
            <Txt variant="body" color="ink2">
              {state === 'expired'
                ? 'Verification links work once and expire after 24 hours. Send yourself a new one.'
                : 'Open the link from the email again, or send yourself a new one.'}
            </Txt>
            {notice ? <Txt variant="caption" color="ink2">{notice}</Txt> : null}
            <Button
              label={user ? 'Send a new link' : 'Sign in to send a new link'}
              variant="primary"
              onPress={() => void sendNewLink()}
              loading={sending}
            />
          </>
        )}

        {state === 'error' && (
          <>
            <Txt variant="displayM">We couldn't verify your email</Txt>
            <Txt variant="body" color="ink2">
              {loadErrorSubtitle(failure)}
            </Txt>
            <Button
              label="Try again"
              variant="primary"
              onPress={() => {
                started.current = false;
                setAttempt((n) => n + 1);
              }}
            />
            <Button label="Go to home" variant="secondary" onPress={() => router.replace('/')} />
          </>
        )}
      </View>
    </Screen>
  );
}
