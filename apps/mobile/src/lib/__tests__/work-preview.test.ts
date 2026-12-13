// LA-04 F5: the book detail preview carried in the link.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { previewFromParams, workHref } from '../workPreview';

describe('workHref / previewFromParams', () => {
  test('round-trips title, cover and author, with characters a URL would break on', () => {
    const href = workHref('w1', { title: 'Cats & Dogs? 100% #1', cover_id: 42, author_name: 'A. Writer' });
    const query = new URLSearchParams(href.split('?')[1]);
    assert.ok(href.startsWith('/work/w1?'));
    assert.deepEqual(previewFromParams(Object.fromEntries(query)), {
      title: 'Cats & Dogs? 100% #1', coverId: 42, author: 'A. Writer',
    });
  });

  test('no title, no params: a bare id link', () => {
    assert.equal(workHref('w1', { cover_id: 3 }), '/work/w1');
    assert.equal(workHref('w1'), '/work/w1');
    assert.equal(previewFromParams({ cover: '3' }), null);
  });

  test('a bad cover is dropped, not drawn', () => {
    assert.equal(previewFromParams({ title: 'T', cover: 'abc' })?.coverId, null);
    assert.equal(previewFromParams({ title: 'T', cover: '-1' })?.coverId, null);
    assert.equal(workHref('w1', { title: 'T', cover_id: null }), '/work/w1?title=T');
  });
});
