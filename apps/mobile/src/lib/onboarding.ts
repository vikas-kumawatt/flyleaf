// Onboarding after sign-up (LA-03, PRD §4.1, §6.8–§6.12).
//
// Import comes first ("offered before manual setup"), then favourites, follow
// suggestions and the current read, then Home. Every step can be skipped.
// Genre picking (§6.9) is not built: there is no genre API yet (owner decision
// on SO-5x, deferred again in LA-03).
//
// The flow lives for one app session: a reader who closes the app mid-way
// lands on Home next time, which every step's "skip" leads to anyway.

export const ONBOARDING_STEPS = ['import', 'favourites', 'follow', 'current'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** The query a screen gets when it is shown as an onboarding step. */
export const FLOW_PARAM = 'onboarding';

const PATHS: Record<OnboardingStep, string> = {
  import: '/onboarding/import',
  favourites: `/profile/favourites?flow=${FLOW_PARAM}`,
  follow: `/onboarding/follow?flow=${FLOW_PARAM}`,
  current: '/onboarding/current',
};

export function onboardingPath(step: OnboardingStep): string {
  return PATHS[step];
}

/** Where to go after `step`: the next step, or Home after the last. */
export function nextOnboardingPath(step: OnboardingStep): string {
  const next = ONBOARDING_STEPS[ONBOARDING_STEPS.indexOf(step) + 1];
  return next ? PATHS[next] : '/';
}

let startedAt: number | null = null;
let skipped = new Set<OnboardingStep>();

/** Called once, when the account has been created. */
export function startOnboarding(now: number = Date.now()): void {
  startedAt = now;
  skipped = new Set();
}

/** A step left without doing anything in it. Skipping twice counts once. */
export function markStepSkipped(step: OnboardingStep): void {
  skipped.add(step);
}

/**
 * The `onboarding_completed` properties (PRD §28): seconds since sign-up and
 * the steps skipped, in flow order. null when no flow was started in this app
 * session, so a stray call cannot send a made-up duration.
 */
export function onboardingSummary(now: number = Date.now()): { duration_seconds: number; steps_skipped: OnboardingStep[] } | null {
  if (startedAt === null) return null;
  return {
    duration_seconds: Math.max(0, Math.round((now - startedAt) / 1000)),
    steps_skipped: ONBOARDING_STEPS.filter((s) => skipped.has(s)),
  };
}

/** Ends the flow; returns the summary to send. */
export function finishOnboarding(now: number = Date.now()): ReturnType<typeof onboardingSummary> {
  const summary = onboardingSummary(now);
  startedAt = null;
  skipped = new Set();
  return summary;
}
