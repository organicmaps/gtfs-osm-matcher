import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feedStopCoverage, stopCoverageStatus } from '../src/services/stopCoverage';

test('feed coverage excludes operational stops from both percentages', () => {
    const stats = { total: 14, noPublicService: 6, matchId: 3, noMatch: 2, empty: 1 };
    assert.deepEqual(feedStopCoverage(stats), { matchedPercent: 62.5, label: '63% matched · 37% unmatched' });
});

test('a feed with no passenger stops has no coverage percentage', () => {
    const stats = { total: 3, noPublicService: 3, matchId: 0, noMatch: 0, empty: 0 };
    assert.deepEqual(feedStopCoverage(stats), { label: 'No passenger stops' });
});

test('older feeds use their reported total for coverage', () => {
    const stats = { total: 10, matchId: 4, noMatch: 1, empty: 1 };
    assert.deepEqual(feedStopCoverage(stats), { matchedPercent: 80, label: '80% matched · 20% unmatched' });
});

test('zero-passenger routes and variants have neutral coverage even with a legacy failure status', () => {
    assert.equal(stopCoverageStatus({ status: 'not-applicable', matched: 0, total: 0 }), 'not-applicable');
    assert.equal(stopCoverageStatus({ status: 'unmatched', matched: 0, total: 0 }), 'not-applicable');
    assert.equal(stopCoverageStatus({ status: 'unmatched', matched: 0, total: 2 }), 'unmatched');
    assert.equal(stopCoverageStatus({ status: 'partial', matched: 1, total: 2 }), 'partial');
    assert.equal(stopCoverageStatus({ status: 'matched', matched: 2, total: 2 }), 'matched');
    assert.equal(stopCoverageStatus(), 'unknown');
});
