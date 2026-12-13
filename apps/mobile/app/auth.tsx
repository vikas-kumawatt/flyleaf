// Comprehensive Auth Modal (SL-20, SL-21, SL-22, PRD §6.2-§6.7).
//
// Modes:
// 1. welcome: 3-card carousel + "Look around first" (guest entry)
// 2. login: Returning user login with enumeration protection & forgot link
// 3. signup_step1: Email + password strength meter + DOB age gate (>= 13)
// 4. signup_step2: Username (live validation + reserved check) + avatar preview
// 5. forgot: Password reset request with safe confirmation copy
// 6. reset: Reset password with token
// 7. verify: Email verification notice with 60s cooldown timer

import React, { useState, useEffect, useRef } from 'react';
import {
  Alert,
  View,
  ScrollView,
  Pressable,
  TextInput,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api, FlyleafApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import {
  validateUsername,
  validatePassword,
  validateDob,
  applyAgeGate,
} from '@/lib/auth-validation';
import { isDeviceAgeGated, recordDeviceAgeGate } from '@/lib/ageGate';
import { loginErrorMessage, transientAuthError } from '@/lib/authErrors';
import { RESTORED_MESSAGE, RESTORED_TITLE } from '@/lib/accountDeletion';
import { createUsernameChecker, type UsernameStatus } from '@/lib/usernameCheck';
import { ONBOARDING_STEPS, onboardingPath, startOnboarding } from '@/lib/onboarding';
import { WelcomeCarousel } from '@/ui/WelcomeCarousel';
import { Button, Card, Field, Screen, Txt, sheet } from '@/ui/components';
import { space, radius, useTheme, fontFamilies } from '@/ui/tokens';
import { TopInset } from '@/ui/ScreenHeader';

type AuthMode =
  | 'welcome'
  | 'login'
  | 'signup_step1'
  | 'signup_step2'
  | 'forgot'
  | 'reset'
  | 'verify';

export default function AuthScreen() {
  const c = useTheme();
  const router = useRouter();
  const { signIn, signUp } = useSession();
  // /reset-password and /verify-email send people here for a new link.
  const { mode: initialMode } = useLocalSearchParams<{ mode?: string }>();

  const [mode, setMode] = useState<AuthMode>(
    initialMode === 'forgot' || initialMode === 'login' ? initialMode : 'welcome',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // Empty: a pre-filled adult date let anyone tap through the age gate (A-07-004).
  const [dob, setDob] = useState('');
  const [username, setUsername] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  // Verification cooldown timer (60s)
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const interval = setInterval(() => setCooldown((t) => t - 1), 1000);
    return () => clearInterval(interval);
  }, [cooldown]);

  // Username validation state
  const usernameCheck = validateUsername(username);

  // Live availability, 400 ms after typing stops (PRD §6.7)
  const [usernameStatus, setUsernameStatus] = useState<UsernameStatus>({ state: 'idle' });
  const checker = useRef<ReturnType<typeof createUsernameChecker> | null>(null);
  checker.current ??= createUsernameChecker((u, signal) => api.checkUsername(u, signal), setUsernameStatus);
  useEffect(() => () => checker.current?.dispose(), []);
  useEffect(() => {
    checker.current?.update(usernameCheck.valid ? username.trim().toLowerCase() : null);
  }, [username, usernameCheck.valid]);
  const passwordCheck = validatePassword(password);
  // Neutral age gate (D-07b-1): an under-13 date flags this device.
  const [deviceGated, setDeviceGated] = useState(false);
  useEffect(() => {
    void isDeviceAgeGated().then(setDeviceGated);
  }, []);
  const dobCheck = applyAgeGate(validateDob(dob), deviceGated);

  // ---------------------------------------------------------------- Actions
  const handleLogin = async () => {
    setGeneralError(null);
    if (!email || !password) {
      setGeneralError('Please enter both your email and password.');
      return;
    }

    setBusy(true);
    try {
      const { restored } = await signIn(email.trim(), password);
      router.back();
      if (restored) Alert.alert(RESTORED_TITLE, RESTORED_MESSAGE);
    } catch (err) {
      // PRD §6.4: one message for a wrong email or a wrong password. Only a
      // 401 invalid_credentials says "incorrect"; a 429, 5xx or no
      // connection says so (authErrors.ts).
      setGeneralError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSignupStep1 = () => {
    setGeneralError(null);
    if (!email || !email.includes('@')) {
      setGeneralError('Please enter a valid email address.');
      return;
    }
    if (!passwordCheck.valid) {
      setGeneralError(passwordCheck.error ?? 'Password is too short.');
      return;
    }
    if (!dobCheck.valid) {
      if (dobCheck.underage) {
        void recordDeviceAgeGate();
        setDeviceGated(true);
      }
      setGeneralError(dobCheck.error ?? 'Please check your date of birth.');
      return;
    }
    setMode('signup_step2');
  };

  const handleSignupSubmit = async () => {
    setGeneralError(null);
    if (!usernameCheck.valid) {
      setGeneralError(usernameCheck.error ?? 'Please choose a valid username.');
      return;
    }

    setBusy(true);
    try {
      await signUp(email.trim(), username.trim().toLowerCase(), password, dob.trim());
      // PRD §4.1: onboarding, import first, every step skippable (LA-03).
      startOnboarding();
      router.replace(onboardingPath(ONBOARDING_STEPS[0]) as any);
    } catch (err: any) {
      if (err instanceof FlyleafApiError && err.code === 'username_taken') {
        setGeneralError('That username is already taken. Try another.');
      } else if (err instanceof FlyleafApiError && err.code === 'email_taken') {
        setGeneralError('An account with that email already exists.');
      } else {
        setGeneralError(transientAuthError(err) ?? err?.message ?? 'Could not create account. Try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleForgotPassword = async () => {
    setGeneralError(null);
    if (!email || !email.includes('@')) {
      setGeneralError('Please enter your email address.');
      return;
    }

    setBusy(true);
    try {
      await api.forgotPassword(email.trim());
      // PRD §6.5: Identical copy regardless of whether the email exists
      setSuccessNotice('If that email is registered, we sent a password reset link.');
    } catch (err) {
      // Nothing was sent: say why. Neither depends on the email existing.
      const transient = transientAuthError(err);
      if (transient) setGeneralError(transient);
      else setSuccessNotice('If that email is registered, we sent a password reset link.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    setGeneralError(null);
    if (!resetToken.trim()) {
      setGeneralError('Please enter the reset token.');
      return;
    }
    if (password.length < 10) {
      setGeneralError('New password must be at least 10 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setGeneralError('Passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      await api.resetPassword(resetToken.trim(), password);
      setSuccessNotice('Password reset successfully. You can now sign in.');
      setMode('login');
    } catch (err: any) {
      setGeneralError(transientAuthError(err) ?? err?.message ?? 'Invalid or expired token.');
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (cooldown > 0) return;
    // Never a green and a red notice at once (LA-04 F14).
    setSuccessNotice(null);
    setGeneralError(null);
    setBusy(true);
    try {
      await api.resendVerification();
      setCooldown(60);
      setSuccessNotice('Verification email sent.');
    } catch (err: any) {
      // Offline or a server error says so; "wait" is for being told to wait.
      setGeneralError(transientAuthError(err) ?? 'Could not resend email. Please wait before retrying.');
    } finally {
      setBusy(false);
    }
  };

  // ---------------------------------------------------------------- Render Modes
  if (mode === 'welcome') {
    return (
      <Screen>
        <TopInset />
        <WelcomeCarousel
          onGetStarted={() => setMode('signup_step1')}
          onLogin={() => setMode('login')}
          onLookAround={() => router.back()}
        />
      </Screen>
    );
  }

  // One inline notice, set just above the primary action of whichever form is
  // showing: errors in critical, confirmations in positive. No boxed banner.
  const notices = (
    <>
      {generalError ? (
        <View style={styles.notice} accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Ionicons name="alert-circle-outline" size={16} color={c.critical} />
          <Txt variant="caption" color="critical" style={{ flex: 1 }}>
            {generalError}
          </Txt>
        </View>
      ) : null}
      {successNotice ? (
        <View style={styles.notice} accessibilityLiveRegion="polite">
          <Ionicons name="checkmark-circle-outline" size={16} color={c.positive} />
          <Txt variant="caption" color="positive" style={{ flex: 1 }}>
            {successNotice}
          </Txt>
        </View>
      ) : null}
    </>
  );

  return (
    <Screen>
      <TopInset />
      <ScrollView contentContainerStyle={sheet.pad} keyboardShouldPersistTaps="handled">
        {/* Modal Top Bar */}
        <View style={[sheet.row, { justifyContent: 'space-between' }]}>
          <Pressable
            onPress={() => {
              setGeneralError(null);
              setSuccessNotice(null);
              if (mode === 'signup_step2') setMode('signup_step1');
              else if (mode === 'signup_step1' || mode === 'login') setMode('welcome');
              else setMode('login');
            }}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            style={styles.iconButton}
          >
            <Ionicons name="arrow-back" size={24} color={c.ink} />
          </Pressable>

          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={styles.iconButton}
          >
            <Ionicons name="close" size={24} color={c.muted} />
          </Pressable>
        </View>

        {/* ------------------------------------------------ Login Mode */}
        {mode === 'login' && (
          <View style={{ gap: space[4] }}>
            <Txt variant="displayM">Sign in</Txt>

            <Field
              label="Email"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              placeholder="name@example.com"
            />

            <PasswordInput
              label="Password"
              value={password}
              onChangeText={setPassword}
              placeholder="Enter password"
              show={showPassword}
              onToggle={() => setShowPassword(!showPassword)}
            />

            <View style={{ alignItems: 'flex-start' }}>
              <Button label="Forgot password?" variant="tertiary" onPress={() => setMode('forgot')} />
            </View>

            {notices}

            <Button label="Sign in" variant="primary" onPress={handleLogin} loading={busy} />

            <View style={styles.switchRow}>
              <Txt variant="body" color="ink2">
                New to Flyleaf?
              </Txt>
              <Button label="Create account" variant="tertiary" onPress={() => setMode('signup_step1')} />
            </View>
          </View>
        )}

        {/* ------------------------------------------------ Sign Up Step 1 */}
        {mode === 'signup_step1' && (
          <View style={{ gap: space[4] }}>
            <View style={{ gap: space[1] }}>
              <Txt variant="displayM">Create an account</Txt>
              <Txt variant="caption" color="muted">
                Step 1 of 2 · Account credentials
              </Txt>
            </View>

            <Field
              label="Email"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              placeholder="name@example.com"
            />

            <View style={{ gap: space[2] }}>
              <PasswordInput
                label="Password"
                value={password}
                onChangeText={setPassword}
                placeholder="Min 10 characters"
                show={showPassword}
                onToggle={() => setShowPassword(!showPassword)}
              />

              {/* Password strength indicator */}
              {password.length > 0 && (
                <View style={{ flexDirection: 'row', gap: space[1], alignItems: 'center' }}>
                  {[1, 2, 3, 4].map((step) => (
                    <View
                      key={step}
                      style={{
                        flex: 1,
                        height: 4,
                        borderRadius: radius.xs,
                        backgroundColor:
                          step <= passwordCheck.score
                            ? passwordCheck.score < 2
                              ? c.critical
                              : c.accent
                            : c.line,
                      }}
                    />
                  ))}
                  <Txt variant="micro" color="muted" style={{ marginLeft: space[1] }}>
                    {passwordCheck.score < 2
                      ? 'Weak'
                      : passwordCheck.score < 3
                      ? 'Fair'
                      : passwordCheck.score < 4
                      ? 'Good'
                      : 'Strong'}
                  </Txt>
                </View>
              )}
            </View>

            <Field label="Date of birth" value={dob} onChangeText={setDob} placeholder="YYYY-MM-DD" />

            {notices}

            <Button label="Continue to profile" variant="primary" onPress={handleSignupStep1} />

            <View style={styles.switchRow}>
              <Txt variant="body" color="ink2">
                Already have an account?
              </Txt>
              <Button label="Sign in" variant="tertiary" onPress={() => setMode('login')} />
            </View>
          </View>
        )}

        {/* ------------------------------------------------ Sign Up Step 2 (Username + Avatar) */}
        {mode === 'signup_step2' && (
          <View style={{ gap: space[4] }}>
            <View style={{ gap: space[1] }}>
              <Txt variant="displayM">Choose your username</Txt>
              <Txt variant="caption" color="muted">
                Step 2 of 2 · Your identity on Flyleaf
              </Txt>
            </View>

            {/* Avatar Preview */}
            <View style={{ alignItems: 'center', gap: space[2] }}>
              <View
                style={{
                  width: 80,
                  height: 80,
                  borderRadius: radius.pill,
                  backgroundColor: c.accentSoft,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Txt variant="displayM" color="accent">
                  {(username || email || 'F').charAt(0).toUpperCase()}
                </Txt>
              </View>
              <Txt variant="caption" color="muted">
                Typographic avatar
              </Txt>
            </View>

            <View style={{ gap: space[1] }}>
              <Txt variant="micro" color="ink2">
                Username
              </Txt>
              <View
                style={[
                  styles.input,
                  {
                    backgroundColor: c.surface,
                    borderColor: username.length > 0 && !usernameCheck.valid ? c.critical : c.lineStrong,
                    flexDirection: 'row',
                    alignItems: 'center',
                  },
                ]}
              >
                <Txt variant="body" color="muted" style={{ marginRight: 2 }}>
                  @
                </Txt>
                <TextInput
                  value={username}
                  onChangeText={setUsername}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="username"
                  placeholderTextColor={c.muted}
                  accessibilityLabel="Username"
                  style={{ flex: 1, color: c.ink, fontSize: 15, fontFamily: fontFamilies.uiRegular }}
                />
                {usernameCheck.valid && usernameStatus.state === 'checking' && (
                  <ActivityIndicator size="small" color={c.muted} />
                )}
                {usernameCheck.valid && usernameStatus.state === 'available' && (
                  <Ionicons name="checkmark-circle" size={18} color={c.positive} accessibilityLabel="Available" />
                )}
                {usernameCheck.valid && usernameStatus.state === 'unavailable' && (
                  <Ionicons name="close-circle" size={18} color={c.critical} accessibilityLabel="Not available" />
                )}
              </View>
              {username.length > 0 && !usernameCheck.valid ? (
                <Txt variant="caption" color="critical">
                  {usernameCheck.error}
                </Txt>
              ) : usernameStatus.state === 'unavailable' ? (
                <View style={{ gap: space[1] }}>
                  <Txt variant="caption" color="critical">
                    {usernameStatus.reason === 'taken' ? 'That username is taken.' : 'That username is not available.'}
                    {usernameStatus.suggestions.length > 0 ? ' Try one of these:' : ''}
                  </Txt>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space[4] }}>
                    {usernameStatus.suggestions.map((s) => (
                      <Pressable
                        key={s}
                        onPress={() => setUsername(s)}
                        accessibilityRole="button"
                        accessibilityLabel={`Use ${s}`}
                        style={{ minHeight: 44, minWidth: 44, justifyContent: 'center' }}
                      >
                        <Txt variant="caption" color="accent" style={{ fontWeight: '500' }}>
                          @{s}
                        </Txt>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : (
                <Txt variant="caption" color="muted">
                  3–20 characters: letters, numbers, underscores
                </Txt>
              )}
            </View>

            {notices}

            <Button
              label="Create account"
              variant="primary"
              onPress={handleSignupSubmit}
              loading={busy}
              disabled={!usernameCheck.valid || usernameStatus.state === 'unavailable'}
            />
          </View>
        )}

        {/* ------------------------------------------------ Forgot Password Mode */}
        {mode === 'forgot' && (
          <View style={{ gap: space[4] }}>
            <View style={{ gap: space[2] }}>
              <Txt variant="displayM">Reset password</Txt>
              <Txt variant="body" color="ink2">
                Enter your registered email address and we will send you a link to reset your password.
              </Txt>
            </View>

            <Field
              label="Email"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              placeholder="name@example.com"
            />

            {notices}

            <Button label="Send reset link" variant="primary" onPress={handleForgotPassword} loading={busy} />

            <Button label="I have a reset token" variant="tertiary" onPress={() => setMode('reset')} />
          </View>
        )}

        {/* ------------------------------------------------ Reset Password Mode */}
        {mode === 'reset' && (
          <View style={{ gap: space[4] }}>
            <Txt variant="displayM">Set new password</Txt>

            <Field
              label="Reset token"
              value={resetToken}
              onChangeText={setResetToken}
              placeholder="Paste token from email"
            />

            <Field
              label="New password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              placeholder="Min 10 characters"
            />

            <Field
              label="Confirm new password"
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              placeholder="Re-enter password"
            />

            {notices}

            <Button label="Change password" variant="primary" onPress={handleResetPassword} loading={busy} />
          </View>
        )}

        {/* ------------------------------------------------ Verify Email Mode */}
        {mode === 'verify' && (
          <View style={{ gap: space[4] }}>
            <View style={{ gap: space[2] }}>
              <Txt variant="displayM">Check your email</Txt>
              <Txt variant="body" color="ink2">
                We sent a verification link to {email || 'your email'}.
              </Txt>
            </View>

            {notices}

            <Button
              label="Continue to Flyleaf"
              variant="primary"
              onPress={() => router.back()}
            />

            <Button
              label={cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend verification email'}
              variant="tertiary"
              onPress={handleResendVerification}
              disabled={cooldown > 0}
              loading={busy}
            />
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

// A password field with its label above and a show/hide toggle at the end, so it
// matches Field. Field itself cannot hold the toggle.
function PasswordInput({
  label,
  value,
  onChangeText,
  placeholder,
  show,
  onToggle,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder: string;
  show: boolean;
  onToggle: () => void;
}) {
  const c = useTheme();
  return (
    <View style={{ gap: space[1] }}>
      <Txt variant="micro" color="ink2">
        {label}
      </Txt>
      <View style={[styles.passwordContainer, { backgroundColor: c.surface, borderColor: c.lineStrong }]}>
        <TextInput
          value={value}
          onChangeText={onChangeText}
          secureTextEntry={!show}
          autoCapitalize="none"
          placeholder={placeholder}
          placeholderTextColor={c.muted}
          accessibilityLabel={label}
          style={[styles.passwordInput, { color: c.ink }]}
        />
        <Pressable
          onPress={onToggle}
          accessibilityRole="button"
          accessibilityLabel={show ? 'Hide password' : 'Show password'}
          style={styles.eyeButton}
        >
          <Ionicons name={show ? 'eye-off-outline' : 'eye-outline'} size={20} color={c.muted} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
  },
  switchRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    columnGap: space[1],
  },
  input: {
    minHeight: 48,
    paddingHorizontal: space[3],
    borderRadius: radius.md,
    borderWidth: 1,
    fontSize: 15,
    fontFamily: fontFamilies.uiRegular,
  },
  passwordContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  passwordInput: {
    flex: 1,
    paddingHorizontal: space[3],
    fontSize: 15,
    fontFamily: fontFamilies.uiRegular,
    minHeight: 48,
  },
  eyeButton: {
    minWidth: 44,
    paddingHorizontal: space[3],
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
