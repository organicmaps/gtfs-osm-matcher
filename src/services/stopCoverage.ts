export type FeedMatchStats = {
    total: number;
    matchId: number;
    noMatch: number;
    empty: number;
    noPublicService?: number;
};

export function feedStopCoverage(stats: FeedMatchStats) {
    const passengerStops = stats.total - (stats.noPublicService ?? 0);
    if (passengerStops === 0) return { label: 'No passenger stops' };

    const unmatched = stats.noMatch + stats.empty;
    const matchedPercent = (passengerStops - unmatched) / passengerStops * 100;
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
