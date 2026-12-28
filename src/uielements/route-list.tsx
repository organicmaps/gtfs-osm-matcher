import { useContext, useLayoutEffect, useMemo, useState } from "preact/hooks";
import { SelectionContext } from "../app";
import { DATA_BASE_URL } from "../config";
import { RoutesMap, type FullRouteDisplayEntry } from "./routes";
import { cls } from "./cls";
import { getRouteVariants, type RouteVariant } from "../services/routeVariants";
import { memoFetch } from "../services/memoFetch";
import type { StopMatch } from "../services/stopCoverage";
import { RouteMatchStatus } from "./route-match-status";

import "./route-list.css";

export type RouteIndexEntry = {
    routeId: string;
    shortName: string;
    longName: string;
    routeType: string;
    typeRaw: string;
    agency: string;
    byteOffset: number;
    byteLength: number;
    relationMatch?: { status: 'matched' | 'partial' | 'unmatched'; matchedVariants: number; totalVariants: number };
    stopMatch?: StopMatch;
    modeIgnored?: boolean;
    color?: string;
};

export type RouteWithVariants = {
    index: RouteIndexEntry;
    variants: RouteVariant[];
};

const routeIndexCache: { [region: string]: Promise<RouteIndexEntry[]> } = {};

export function getRouteIndex(reportRegion: string): Promise<RouteIndexEntry[]> {
    return memoFetch(routeIndexCache, reportRegion, () =>
        fetch(`${DATA_BASE_URL}/${reportRegion}/routes.ndjson`)
            .then(r => {
                if (!r.ok) throw new Error(`${r.status} for routes.ndjson`);
                return r.text();
            })
            .then(text => {
                const entries = text.trim().split('\n').map(line => JSON.parse(line));
                if (import.meta.env.DEV) console.log(`Route index loaded: ${entries.length} routes for ${reportRegion}`);
                return entries;
            })
    );
}

type RoutePillProps = {
    route: RouteIndexEntry;
    variants: RouteVariant[];
    selectedRouteId: string | null;
    selectedVariantInx: number | null;
    reportRegion: string;
    onSelectRoute: (routeId: string) => void;
    onSelectVariant: (routeId: string, variantInx: number) => void;
};

function RoutePill({ route: r, variants, selectedRouteId, selectedVariantInx, reportRegion, onSelectRoute, onSelectVariant }: RoutePillProps) {
    const { openRoute } = useContext(SelectionContext);
    const isSelected = selectedRouteId === r.routeId;
    return (
        <span
            onClick={() => onSelectRoute(r.routeId)}
            className={cls('route-pill', (!selectedRouteId || isSelected) && 'route-pill--selected')}>
            {r.shortName || r.routeId}
            <a href={`#/match-report/${reportRegion}/selection/route/${encodeURIComponent(r.routeId)}`}
                className="route-open-link"
                title="Open in routes panel"
                aria-label="Open in routes panel"
                onClick={e => {
                    e.stopPropagation();
                    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    openRoute(reportRegion, r.routeId);
                }}
            >
                <RouteMatchStatus route={r} compact />
                {'\u2197'}
            </a>
            {variants.length > 1 &&
                <span>
                    {' Variants: '}
                    {variants.map((v, i) =>
                        <span key={v.inx}
                            onClick={e => { e.stopPropagation(); onSelectVariant(r.routeId, v.inx); }}
                            className={cls('route-variant', selectedVariantInx === v.inx && isSelected && 'route-variant--selected')}>
                            {i > 0 && ' '}#{v.inx + 1}{v.dir != null ? (v.dir === 0 ? '\u2191' : '\u2193') : ''}
                        </span>
                    )}
                </span>
            }
        </span>
    );
}

type RouteListProps = {
    reportRegion: string;
    routeIds: string[];
    routeTypes?: string;
    gtfsStopIds: string[];
    showRouteMap: boolean;
};

export function RouteList({ reportRegion, routeIds, routeTypes, gtfsStopIds, showRouteMap }: RouteListProps) {
    const [routesWithVariants, setRoutesWithVariants] = useState<RouteWithVariants[]>([]);
    const [loading, setLoading] = useState(true);
    const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
    const [selectedVariantInx, setSelectedVariantInx] = useState<number | null>(null);

    // Keep byte ranges paired with their feed. MatchInfo memoizes both ID lists.
    useLayoutEffect(() => {
        let cancelled = false;
        setRoutesWithVariants([]);
        setSelectedVariantInx(null);
        setLoading(routeIds.length > 0);
        if (!routeIds.length) {
            setSelectedRouteId(null);
            return;
        }

        async function loadRoutes() {
            const index = await getRouteIndex(reportRegion);
            if (cancelled) return;
            const entries = index.filter(entry => routeIds.includes(entry.routeId));
            const results = await Promise.all(entries.map(async entry => {
                try {
                    const allVariants = await getRouteVariants(
                        reportRegion, entry.routeId, entry.byteOffset, entry.byteLength);
                    const variants = allVariants.filter(v =>
                        v.gtfsIds.some(id => gtfsStopIds.includes(id)) ||
                        v.alternateGtfsIds?.some(id => gtfsStopIds.includes(id)));
                    return variants.length ? { index: entry, variants } : null;
                } catch (e) {
                    if (!cancelled) console.error('Failed to load route', entry.routeId, e);
                    return null;
                }
            }));
            if (cancelled) return;
            const matched = results.filter(r => r !== null);
            setRoutesWithVariants(matched);
            setSelectedRouteId(prev => matched.some(r => r.index.routeId === prev) ? prev : null);
        }

        loadRoutes().catch(e => {
            if (!cancelled) console.error('Failed to load the route index', e);
        }).finally(() => {
            if (!cancelled) setLoading(false);
        });
        return () => { cancelled = true; };
    }, [reportRegion, routeIds, gtfsStopIds]);

    const fullRouteEntries = useMemo<FullRouteDisplayEntry[]>(() => {
        const entries = routesWithVariants.flatMap(({ index: idx, variants }) => {
            if (selectedRouteId && idx.routeId !== selectedRouteId) return [];
            const relevantVariants = selectedRouteId && selectedVariantInx !== null
                ? variants.filter(v => v.inx === selectedVariantInx)
                : variants;
            return relevantVariants.map((v, i) => {
                const coordinates: [number, number][] = [];
                for (let j = 0; j < v.latlon.length; j += 2) {
                    coordinates.push([v.latlon[j + 1], v.latlon[j]]);
                }
                return {
                    routeKey: i === 0 ? idx.shortName || idx.routeId : `${idx.shortName || idx.routeId} #${i + 1}`,
                    coordinates
                };
            });
        });

        return entries;
    }, [routesWithVariants, selectedRouteId, selectedVariantInx]);

    const resolvedRouteIds = useMemo(() => new Set(routesWithVariants.map(r => r.index.routeId)), [routesWithVariants]);
    const unresolvedIds = useMemo(() => routeIds.filter(id => !resolvedRouteIds.has(id)), [routeIds, resolvedRouteIds]);

    const routeTypeHeader = routeTypes ? <div>GTFS route types: <b>{routeTypes}</b></div> : null;
    if (!routeIds.length) return routeTypeHeader;

    const makePillProps = (r: RouteWithVariants) => ({
        route: r.index,
        variants: r.variants,
        selectedRouteId,
        selectedVariantInx,
        reportRegion,
        onSelectRoute: (routeId: string) => {
            setSelectedRouteId(prev => prev === routeId ? null : routeId);
            setSelectedVariantInx(null);
        },
        onSelectVariant: (routeId: string, variantInx: number) => {
            if (selectedRouteId === routeId && selectedVariantInx === variantInx) {
                setSelectedVariantInx(null);
            } else {
                setSelectedRouteId(routeId);
                setSelectedVariantInx(variantInx);
            }
        },
    });

    const unresolvedPills = unresolvedIds.map(id =>
        <span key={id} className={cls('route-pill', loading ? 'route-pill--loading' : 'route-pill--skeleton')}>
            {id}{!loading && ' (unavailable)'}
        </span>
    );

    const grouped = new Map<string, preact.ComponentChildren[]>();
    for (const rwv of routesWithVariants) {
        const t = rwv.index.routeType;
        let arr = grouped.get(t);
        if (!arr) { arr = []; grouped.set(t, arr); }
        arr.push(<RoutePill key={rwv.index.routeId} {...makePillProps(rwv)} />);
    }
    if (unresolvedIds.length > 0) {
        let arr = grouped.get('Unknown');
        if (!arr) { arr = []; grouped.set('Unknown', arr); }
        arr.push(...unresolvedPills);
    }

    return (
        <div>
            {showRouteMap && routesWithVariants.length > 0 && <RoutesMap fullRoutes={fullRouteEntries} />}
            {routeTypeHeader}
            {grouped.size > 1 ? (
                <div>
                    {[...grouped.entries()].map(([type, pills]) => <div key={type} className="route-type-group">
                        <span className="route-type-group-header"><b>{type}:</b> </span>
                        {pills}
                    </div>)}
                </div>
            ) : (
                <div><b>Routes: </b>
                    {[...grouped.values()]}
                </div>
            )}
        </div>
    );
}
