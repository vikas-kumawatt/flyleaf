// LA-03: onboarding puts import first and every step can be skipped
// (PRD §4.1, §6.8–§6.12). The order and the completion event are pure; the
// wiring checks read the screens, as the other app-side tests do.

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ONBOARDING_STEPS,
  finishOnboarding,
  markStepSkipped,
  nextOnboardingPath,
  onboardingPath,
  onboardingSummary,
  startOnboarding,
} from '../onboarding';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const exists = (route: string) => {
  try {
    read(`app${route.split('?')[0]}.tsx`);
    return true;
  } catch {
    return false;
  }
};

describe('order (PRD §4.1)', () => {
  test('import comes first; then favourites, follow suggestions, current read, Home', () => {
    assert.deepEqual([...ONBOARDING_STEPS], ['import', 'favourites', 'follow', 'current']);
    assert.equal(nextOnboardingPath('import'), onboardingPath('favourites'));
    assert.equal(nextOnboardingPath('favourites'), onboardingPath('follow'));
    assert.equal(nextOnboardingPath('follow'), onboardingPath('current'));
    assert.equal(nextOnboardingPath('current'), '/');
  });

  test('every step is a screen that exists and is registered without a second header', () => {
    const layout = read('app/_layout.tsx');
    for (const step of ONBOARDING_STEPS) {
      const path = onboardingPath(step);
      assert.ok(exists(path), `${step}: ${path}`);
      const name = path.split('?')[0]!.slice(1);
      assert.match(layout, new RegExp(`name="${name}" options=\\{\\{[^}]*headerShown: false`), name);
    }
  });

  test('sign-up starts the flow at its first step', () => {
    const auth = read('app/auth.tsx');
    assert.match(auth, /startOnboarding\(\);\s*router\.replace\(onboardingPath\(ONBOARDING_STEPS\[0\]\)/);
    assert.doesNotMatch(auth, /router\.replace\('\/onboarding\/follow'/);
  });
});

describe('onboarding_completed (PRD §28)', () => {
  beforeEach(() => {
    finishOnboarding();
  });

  test('duration from sign-up, skipped steps in flow order, each once', () => {
    startOnboarding(1_000);
    markStepSkipped('current');
    markStepSkipped('import');
    markStepSkipped('import');
    assert.deepEqual(onboardingSummary(73_400), { duration_seconds: 72, steps_skipped: ['import', 'current'] });
  });

  test('nothing skipped is an empty list', () => {
    startOnboarding(0);
    assert.deepEqual(finishOnboarding(5_000), { duration_seconds: 5, steps_skipped: [] });
  });

  test('no summary without a started flow, and finishing ends it', () => {
    assert.equal(onboardingSummary(), null);
    startOnboarding(0);
    assert.notEqual(finishOnboarding(1_000), null);
    assert.equal(finishOnboarding(2_000), null, 'a second finish must not send a second event');
  });

  test('a new sign-up starts from a clean slate', () => {
    startOnboarding(0);
    markStepSkipped('follow');
    startOnboarding(10_000);
    assert.deepEqual(onboardingSummary(10_000)?.steps_skipped, []);
  });
});

describe('every step can be skipped (PRD §4.1 anti-pattern)', () => {
  test('import: "I’ll do this later" goes on and counts as skipped; a started import goes on too', () => {
    const s = read('app/onboarding/import.tsx');
    assert.match(s, /I’ll do this later/);
    assert.match(s, /markStepSkipped\('import'\)/);
    assert.match(s, /nextOnboardingPath\('import'\)/);
    assert.match(s, /track\('import_started', \{ source \}\)/);
    // The flow never waits on the job (§6.8: continues while it runs).
    assert.doesNotMatch(s, /api\.getImport\(|<ImportProgressBanner/);
  });

  test('favourites: in the flow, Skip and an empty Continue go on; outside it, Cancel and Save go back', () => {
    const s = read('app/profile/favourites.tsx');
    assert.match(s, /flow === FLOW_PARAM/);
    assert.match(s, /inOnboarding \? 'Skip' : 'Cancel'/);
    assert.match(s, /inOnboarding && favourites\.length === 0\) return leave\(\)/);
    assert.match(s, /markStepSkipped\('favourites'\)/);
    assert.match(s, /track\('favourites_set', \{ count: favouriteWorkIds\.length \}\)/);
    assert.match(s, /router\.back\(\)/);
  });

  test('follow: in the flow, Skip and Continue go to the next step; from Home, back', () => {
    const s = read('app/onboarding/follow.tsx');
    assert.match(s, /flow === FLOW_PARAM/);
    assert.match(s, /if \(followed\.size === 0\) markStepSkipped\('follow'\)/);
    assert.match(s, /nextOnboardingPath\('follow'\)/);
    assert.match(s, /router\.back\(\)/);
  });

  test('current read: one tap starts the book offline-first; "not reading" ends the flow; both send the completion', () => {
    const s = read('app/onboarding/current.tsx');
    assert.match(s, /saveReadStatus\(work\.id, 'reading'/);
    assert.match(s, /track\('book_started', \{ source: 'onboarding' \}\)/);
    assert.match(s, /I’m not reading anything right now/);
    assert.match(s, /markStepSkipped\('current'\)/);
    assert.match(s, /track\('onboarding_completed', summary\)/);
    assert.match(s, /router\.replace\('\/'\)/);
  });
});

describe('events the server accepts', () => {
  test('every onboarding event is in the API allowlist (others are dropped)', () => {
    const api = readFileSync(join(ROOT, '..', 'api', 'src', 'telemetry', 'index.ts'), 'utf8');
    for (const name of ['import_started', 'favourites_set', 'follow_suggestions_shown', 'book_started', 'onboarding_completed']) {
      assert.match(api, new RegExp(`'${name}'`), name);
    }
  });
});
