export type FeedMatchStats = {
    total: number;
    matchId: number;
    noMatch: number;
    empty: number;
    noPublicService?: number;
    ignoredPassengerStops?: number;
};

export function feedCoverageTitle(stats: FeedMatchStats) {
    return stats.noPublicService == null ? 'Stop coverage' : 'Passenger stop coverage';
}

export function feedStopCoverage(stats: FeedMatchStats) {
    const ignored = stats.ignoredPassengerStops ?? 0;
    const passengerStops = stats.total - (stats.noPublicService ?? 0) - ignored;
    if (stats.total === 0) return { label: 'No stops' };
    if (passengerStops === 0) return { label: ignored ? 'No eligible stops' : 'No passenger stops' };

    const unmatched = stats.noMatch + stats.empty;
    const matchedPercent = 100 * (passengerStops - unmatched) / passengerStops;
    const roundedMatched = Math.round(matchedPercent);
    return {
        matchedPercent,
        label: `${roundedMatched}% matched · ${100 - roundedMatched}% unmatched`,
    };
}

export type StopMatch = {
    status: 'matched' | 'partial' | 'unmatched' | 'not-applicable';
    matched: number;
    total: number;
    anchored?: number;
};

export function stopCoverageStatus(stops?: StopMatch) {
    if (!stops) return 'unknown';
    return stops.total === 0 ? 'not-applicable' : stops.status;
}
