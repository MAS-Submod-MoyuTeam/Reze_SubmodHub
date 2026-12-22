import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG_PLATFORM_FILTERS } from './catalogPlatforms';

test('web catalog offers windows, android, and macos', () => {
  assert.deepEqual(
    CATALOG_PLATFORM_FILTERS.map((option) => option.id),
    ['all', 'windows', 'android', 'macos'],
  );
  // Linux has no release plan; showing it would offer an empty filter.
  assert.ok(!CATALOG_PLATFORM_FILTERS.some((option) => String(option.id) === 'linux'));
});
