// LA-04: every screen's loading, empty and error states. A failed load must
// never look like an empty one (an empty one invites the wrong action: new
// starter shelves, an empty favourites list saved over the real one), a
// skeleton must end, and only "no answer at all" blames the connection.
// The matrix is docs/audit/findings/LA-04-states.md.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FlyleafApiError } from '@flyleaf/api-client';
import { loadErrorSubtitle, stateForError } from '../useRemote';

const appDir = fileURLToPath(new URL('../../../app/', import.meta.url));
const read = (rel: string) => readFileSync(join(appDir, rel), 'utf8');
const ui = (rel: string) => readFileSync(fileURLToPath(new URL(`../../ui/${rel}`, import.meta.url)), 'utf8');

/** `first` appears in the source, and before `then`: the error branch is checked before the empty one. */
function before(src: string, first: string, then: string, file: string) {
  const a = src.indexOf(first);
  const b = src.indexOf(then);
  assert.ok(a >= 0, `${file}: missing ${first}`);
  assert.ok(b >= 0, `${file}: missing ${then}`);
  assert.ok(a < b, `${file}: ${first} must come before ${then}`);
}

describe('what a failed load says', () => {
  const api = (status: number) => new FlyleafApiError('x', 'x', undefined, status);

  test('a 404 is missing, any other status is the server, no status is the connection', () => {
    assert.equal(stateForError(api(404)), 'missing');
    assert.equal(stateForError(api(500)), 'server');
    assert.equal(stateForError(api(503)), 'server');
    assert.equal(stateForError(api(403)), 'server');
    assert.equal(stateForError(new TypeError('Network request failed')), 'error');
    assert.equal(stateForError(new FlyleafApiError('network', 'x')), 'error');
  });

  test('only "no answer at all" tells the reader to check their connection', () => {
    assert.match(loadErrorSubtitle('error'), /connection/);
    for (const kind of ['server', 'missing'] as const) {
      assert.doesNotMatch(loadErrorSubtitle(kind), /connection/);
      assert.match(loadErrorSubtitle(kind), /our side/);
    }
  });

  test('RemoteStatus uses the same words, not a copy of them', () => {
    const src = ui('RemoteStatus.tsx');
    assert.match(src, /loadErrorSubtitle\(/);
    assert.doesNotMatch(src, /Check your connection/);
  });

  test('no screen hard-codes "check your connection" for a failure of any kind', () => {
    // Allowed: places that already know the reader is offline, and the
    // onboarding step whose copy also offers the skip.
    const allowed = new Set(['onboarding/follow.tsx']);
    const files: string[] = [];
    const walk = (dir: string, rel = '') => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const r = rel ? `${rel}/${name}` : name;
        if (statSync(full).isDirectory()) walk(full, r);
        else if (name.endsWith('.tsx')) files.push(r);
      }
    };
    walk(appDir);
    assert.ok(files.length > 50);
    const offenders = files.filter((f) => !allowed.has(f) && /Check your connection/.test(read(f)));
    assert.deepEqual(offenders, []);
  });
});

describe('a failed load that would invite the wrong action', () => {
  test('favourites: a failed load shows the error and Save is off, so [] is never saved over the real list', () => {
    const src = read('profile/favourites.tsx');
    assert.match(src, /setLoadFailed\(stateForError\(err\)\)/);
    assert.match(src, /if \(loadFailed\) return;/);
    assert.match(src, /disabled=\{saving \|\| loadFailed !== null\}/);
    before(src, ') : loadFailed ? (', '{/* Render 4 slots */}', 'favourites');
  });

  test('profile tab: no false zeros, no empty favourites, no "Set goal", no Edit that saves blanks', () => {
    const src = read('(tabs)/profile.tsx');
    assert.match(src, /setProfileFailed\(stateForError\(profileRes\.reason\)\)/);
    assert.doesNotMatch(src, /followerCount \?\? 0|followingCount \?\? 0/);
    assert.match(src, /label="Edit profile"\s+variant="secondary"\s+disabled=\{!profile\}/);
    before(src, '!profile && profileFailed ? (', '{/* 2. FAVOURITES', 'profile');
    assert.match(src, /setGoalFailed\(goalRes\.status === 'rejected'\)/);
    assert.match(src, /goal \|\| !goalFailed \? \(\s*<GoalRing/);
  });

  test('shelves tab: a failed load of Mine is an error, never the starter shelves', () => {
    const src = read('(tabs)/shelves.tsx');
    assert.match(src, /const \[loading, setLoading\] = useState\(true\);/);
    for (const setter of ['setMineFailed', 'setSavedFailed', 'setBrowseFailed']) {
      assert.match(src, new RegExp(`${setter}\\(stateForError\\(err\\)\\)`), setter);
    }
    before(src, 'mineFailed && shelves.length === 0', 'Empty state with 3 Start with one of these', 'shelves mine');
    before(src, 'savedFailed && savedShelves.length === 0', 'title="No saved shelves yet"', 'shelves saved');
    before(src, 'browseFailed && browseShelvesList.length === 0', "'No curated shelves yet'", 'shelves curated');
  });
});

describe('a failed load is not "no results" or "nothing here"', () => {
  // [file, error branch, the empty branch it must precede]
  const cases: [string, string, string][] = [
    ['(tabs)/discover.tsx', 'curatedFailed && curatedLists.length === 0', 'title="No community lists yet"'],
    ['(tabs)/discover.tsx', 'title="Search isn’t working right now"', 'title={`No results for'],
    ['log.tsx', ') : failed && q.trim().length >= 2 ? (', "'No books match that search'"],
    ['onboarding/current.tsx', ') : failed && q.trim().length >= 2 ? (', 'No books match “{q.trim()}”'],
    ['import/index.tsx', 'historyFailed && pastImports.length === 0', 'No imports yet'],
    ['import/unmatched.tsx', ') : failed ? (', 'title="Every book is sorted"'],
    ['work/[id].tsx', 'reviewsFailed && reviewsList.length === 0', 'title="No reviews yet"'],
    ['read/[id]/comments.tsx', 'title="Couldn’t load comments"', '<FlatList'],
    ['diary.tsx', 'syncFailed && reads.length === 0', '<DiaryView reads={reads} />'],
    ['stats.tsx', '!stats && failed ? (', ') : statsEmpty(stats) ? ('],
    ['wall.tsx', 'failed && reads.length === 0', 'title="No covers to display"'],
    ['shelf/deleted.tsx', 'failed && shelves.length === 0', 'title="Nothing deleted recently"'],
    ['moderation/[id].tsx', 'failed && !notice ? (', '<Card style'],
  ];
  for (const [file, error, empty] of cases) {
    test(`${file}: the error state, with Try again, comes before ${empty.slice(0, 32)}`, () => {
      const src = read(file);
      assert.match(src, /stateForError\(/);
      assert.match(src, /label="Try again"/);
      before(src, error, empty, file);
    });
  }

  test('discover: author search keeps a 404 (an older server) as "no authors", anything else is a failure', () => {
    const src = read('(tabs)/discover.tsx');
    assert.match(src, /if \(kind !== 'missing'\) setSearchFailed\(kind\);/);
    assert.match(src, /\}, \[q, activeTab, searchRetry\]\);/);
  });

  test('comments, moderation, the username link: only a 404 says it is gone; the rest can be retried', () => {
    assert.match(read('read/[id]/comments.tsx'), /failed === 'missing' \? \(\s*<EmptyState title="Not available"/);
    assert.match(read('moderation/[id].tsx'), /failed === 'missing' \? \(\s*<EmptyState title="Not found"/);
    const link = read('u/[username]/index.tsx');
    assert.match(link, /if \(kind === 'missing'\) setError\('This account could not be found'\)/);
    assert.match(link, /label="Try again"/);
  });

  test('review detail: inline state, not an Alert that sends the reader back', () => {
    const src = read('review/[id].tsx');
    assert.doesNotMatch(src, /Alert\.alert\('Not found'/);
    assert.match(src, /<RemoteStatus\s+remote=\{\{ state: failed \}\}\s+noun="review"/);
  });

  test('shelf detail: a failed refresh keeps a shelf that already loaded', () => {
    const src = read('shelf/[id].tsx');
    assert.match(src, /if \(!loadedOnce\.current\) \{\s*Alert\.alert\('Shelf unavailable'/);
  });
});

describe('a skeleton always ends', () => {
  test('onboarding current read: a short query clears a search still in flight', () => {
    const src = read('onboarding/current.tsx');
    const short = src.slice(src.indexOf('if (text.trim().length < 2) {'));
    const body = short.slice(0, short.indexOf('return;'));
    assert.match(body, /setSearching\(false\)/);
  });

  test('editions: a failed load is RemoteStatus, not a skeleton for ever', () => {
    const src = read('work/[id]/editions.tsx');
    assert.match(src, /\.catch\(\(err\) => setFailed\(stateForError\(err\)\)\)/);
    before(src, 'if (!work && failed) {', 'if (!work) {', 'editions');
  });

  test('a link without an id ends the skeleton', () => {
    for (const file of ['import/unmatched.tsx', 'read/[id]/comments.tsx', 'review/[id].tsx']) {
      assert.match(read(file), /\{\s*(?:\/\/[^\n]*\s*)*setFailed\('missing'\);\s*setLoading\(false\);\s*return;\s*\}/, file);
    }
    assert.match(read('moderation/[id].tsx'), /if \(!id\) \{\s*setFailed\('missing'\);/);
  });

  test('diary, stats, wall: no user means no skeleton for ever', () => {
    assert.match(read('diary.tsx'), /if \(!user\) \{\s*setLoading\(false\);\s*return;\s*\}/);
    assert.match(read('stats.tsx'), /if \(!targetUserId\) \{\s*setLoading\(false\);\s*return;\s*\}/);
    assert.match(read('wall.tsx'), /if \(!targetUserId\) \{\s*setLoading\(false\);\s*return;\s*\}/);
  });

  test('reading tab: skeletons until this phone’s reads are read, not "Nothing on the go"', () => {
    const src = read('(tabs)/reading.tsx');
    assert.match(src, /const firstLoad = loading && reads\.length === 0;/);
    assert.match(src, /\{firstLoad && <SkeletonList/);
    for (const section of ['reading', 'want_to_read', 'diary']) {
      assert.match(src, new RegExp(`\\{!firstLoad && section === '${section}' && \\(`), section);
    }
  });

  test('year in review and verify email can be tried again', () => {
    assert.match(read('year-in-review.tsx'), /\}, \[year, retry\]\);/);
    const verify = read('verify-email.tsx');
    assert.match(verify, /started\.current = false;\s*setAttempt\(\(n\) => n \+ 1\);/);
  });
});

describe('a server error is not the reader’s connection', () => {
  const files = [
    '(tabs)/index.tsx',
    'notifications.tsx',
    'profile/blocked.tsx',
    'profile/muted.tsx',
    'profile/reports.tsx',
    'profile/requests.tsx',
    'settings/notifications.tsx',
    'settings/privacy.tsx',
    'user/[id]/followers.tsx',
    'user/[id]/following.tsx',
    'scanner.tsx',
    'verify-email.tsx',
  ];
  for (const file of files) {
    test(`${file} picks its words from the kind of failure`, () => {
      const src = read(file);
      assert.match(src, /stateForError\(/);
      assert.match(src, /loadErrorSubtitle\(/);
    });
  }

  test('home: a failed refresh says "offline" only when it was', () => {
    const src = read('(tabs)/index.tsx');
    assert.match(src, /failureKind === 'error'\s*\? 'You are offline\./);
  });
});
