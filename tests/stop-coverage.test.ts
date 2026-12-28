import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feedCoverageTitle, feedStopCoverage, stopCoverageStatus } from '../src/services/stopCoverage';

test('feed coverage excludes operational stops from both percentages', () => {
    const stats = { total: 14, noPublicService: 6, matchId: 3, noMatch: 2, empty: 1 };
    assert.deepEqual(feedStopCoverage(stats), { matchedPercent: 62.5, label: '63% matched · 37% unmatched' });
});

test('one match and one miss give 50% coverage even with two ignored stops', () => {
    const stats = { total: 4, ignoredPassengerStops: 2, matchId: 1, noMatch: 1, empty: 0 };
    const expected = { matchedPercent: 50, label: '50% matched · 50% unmatched' };
    assert.deepEqual(feedStopCoverage(stats), expected);
    assert.deepEqual(feedStopCoverage({ ...stats, total: 5, noPublicService: 1 }), expected);
});

test('a feed with only ignored and operational stops has no coverage percentage', () => {
    const stats = { total: 3, noPublicService: 1, ignoredPassengerStops: 2, matchId: 0, noMatch: 0, empty: 0 };
    assert.deepEqual(feedStopCoverage(stats), { label: 'No eligible stops' });
});

test('a feed with no passenger stops has no coverage percentage', () => {
    const stats = { total: 3, noPublicService: 3, matchId: 0, noMatch: 0, empty: 0 };
    assert.deepEqual(feedStopCoverage(stats), { label: 'No passenger stops' });
});

test('older feeds use their reported total for coverage', () => {
    const stats = { total: 10, matchId: 4, noMatch: 1, empty: 1 };
    assert.deepEqual(feedStopCoverage(stats), { matchedPercent: 80, label: '80% matched · 20% unmatched' });
});

test('coverage titles distinguish missing access data from zero operational stops', () => {
    const stats = { total: 0, matchId: 0, noMatch: 0, empty: 0 };
    assert.equal(feedCoverageTitle(stats), 'Stop coverage');
    assert.equal(feedStopCoverage(stats).label, 'No stops');
    assert.equal(feedCoverageTitle({ ...stats, total: 1, noPublicService: 0 }), 'Passenger stop coverage');
});

test('half percentages round up without losing a point to floating point division', () => {
    const stats = { total: 200, matchId: 29, noMatch: 171, empty: 0 };
    assert.equal(feedStopCoverage(stats).label, '15% matched · 85% unmatched');
});

test('routes and variants without eligible stops have neutral coverage even with a legacy failure status', () => {
    assert.equal(stopCoverageStatus({ status: 'not-applicable', matched: 0, total: 0 }), 'not-applicable');
    assert.equal(stopCoverageStatus({ status: 'unmatched', matched: 0, total: 0 }), 'not-applicable');
    assert.equal(stopCoverageStatus({ status: 'unmatched', matched: 0, total: 2 }), 'unmatched');
    assert.equal(stopCoverageStatus({ status: 'partial', matched: 1, total: 2 }), 'partial');
    assert.equal(stopCoverageStatus({ status: 'matched', matched: 2, total: 2 }), 'matched');
    assert.equal(stopCoverageStatus(), 'unknown');
});
