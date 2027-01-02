import "./selection-info.css";

import { useCallback, useContext, useEffect, useMemo, useState } from "preact/hooks";
import { SelectionContext, type SelectionT } from "../app";
import type { Geometry } from "geojson";

import { getDistanceLonLat } from "../map/distance";
import { LocateMe } from "./locate-me";
import { TagEditor } from "./editor/osm-tags";
import { TagVersionWarning } from './editor/tag-version-warning';

import { cls } from "./cls";
import { RouteList } from "./route-list";
import { OSM_DATA, nwrType, osmFeatureUrl } from "../services/OSMData";
import { CATEGORIES, STRATEGIES, strategiesForCode } from "../services/matchIndex";
import { OsmMatchesSwitch } from "./switch";
import type { Strategy } from "../services/matchIndex";
import { useSyncExternalStore } from "preact/compat";
import { getTileXYZ } from "../services/tile-utils";
import { HtmlMapMarker } from "./editor/map-marker";
import { AddOsmStopController } from "./editor/add-stop-controller";
import { MoveController } from "./editor/move-stop-controller";
import { OSM_QUERY_QUEUE } from "../services/OsmQuerryQueue";
import type { LonLatTuple, OSMElementTags } from "../services/OSMData.types";
import { MatchArrowLayer } from "./match-arrow";

type LonLatOrNull = [number, number] | [null, null];

type StationRoleWarning = { area: string, station: string, role: string };

type OsmFeatureRef = {
    id: string;
    tags: OSMElementTags;
    lon?: number | null;
    lat?: number | null;
    mtch?: string[];
};


const importantTagsRg = /(name|ref|gtfs|bus|train|tram|trolleybus|ferry|station|platform|public_transport)/;

const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * Why the matcher would not write the stop at an OSM feature, in the words of someone fixing
 * OSM rather than the pipeline's own. An unknown code shows as itself.
 *
 * This is the other half of the osm-matches view: a stop drawn at its feed position either
 * anchored exactly there or was refused, and the map cannot tell those apart on its own.
 */
const NOT_ANCHORED_REASON: { [code: string]: string } = {
    idConflict: 'every feature it matched carries another stop’s id',
    severalPositions: 'the features it matched stand in more than one place',
    notANode: 'it matched a way or a relation, which has no single position',
    tooFar: 'the feature it matched is too far away to stand for it',
    pooledCandidate: 'it matched only by proximity, which is not enough to place it',
    noPosition: 'the feature it matched has no position',
};

/**
 * Why the matcher looked at a stop that stands for several places and left it whole. The
 * report writes its own reason codes; these are what they mean to someone fixing OSM, who
 * is the reader here. An unknown code shows as itself rather than as nothing.
 *
 * This is the numerous case, not the exotic one: swiss-opendata plans 2,635 stops and
 * declines 8,040, and a decline is the only one of the two a mapper can argue with.
 */
const NOT_DISSOLVED_REASON: { [code: string]: string } = {
    moreThanMaxParts: 'it matched more places than a split is allowed to make',
    partsCloserThanMinSeparation: 'the places it matched are too close together to tell apart',
    servedInOneDirection: 'every service calls in the same direction, so there is nothing to split',
    stopDoesNotBelongToItsParts: 'the stop lies too far off the places it matched',
    headingCouldNotTellThePartsApart: 'nothing said which place each service calls at',
    residueOverMaxUnassignedShare: 'too many of its services could not be placed',
    aChildsAnchorIsNotAmongItsFeatures: 'one of the stops it would deal to is not anchored to any of its features',
    fewerThanTwoParts: 'the feed names fewer than two parts for it',
    derivedIdCollidesWithAFeedStop: 'the id a part would be published under is already a stop of this feed',
};

export type SelectionInfoProps = {
    selection: SelectionT | null
    showRouteMap: boolean
}
export function SelectionInfo({ selection, showRouteMap }: SelectionInfoProps) {
    const properties = selection?.feature.properties;
    const datasetName = selection?.datasetName;
    const reportRegion = selection?.reportRegion;
    const idTags = selection?.idTags;

    const geometry = selection?.feature.geometry;

    const { onReportSelect } = useContext(SelectionContext);

    return (<>
        <div id={"selection-info"} className={cls(!selection && "hidden")}>
            {selection && <button className="close-button" onClick={() => onReportSelect(null)} title="Close selection">&times;</button>}
            {properties && reportRegion &&
                <MatchInfo {...{ datasetName, properties, geometry, reportRegion, idTags, showRouteMap }} />}
        </div>
    </>
    )
}


/**
 * The keys the detail body writes, mapped to the UI's names — they agree everywhere except
 * the conflict, which the body calls `idConflict`. A key not in STRATEGIES is dropped
 * silently.
 */
const alias = (n: string): Strategy => n === 'idConflict' ? 'conflict' : n as Strategy;

/**
 * Which strategies a stop was matched by, from the detail body when it carries them
 * and from the category code otherwise. The category says what the stop is; these say
 * what was true about it.
 */
function strategiesOf(properties: { [key: string]: any }, datasetName?: string): Strategy[] {
    const written = properties['strategies'];
    if (written) {
        const keys = typeof written === 'string' ? parseJsonSafe<any>(written, null) : written;
        // Accepts either shape: a list of names, or an object keyed by name whose
        // values carry each strategy's detail.
        const names: string[] = Array.isArray(keys) ? keys : (keys ? Object.keys(keys) : []);
        const known = names.map(alias).filter(n => STRATEGIES.some(s => s.key === n)) as Strategy[];

        // Narrowing is reported beside the strategies rather than among them, since it is
        // something routes did to the answer rather than a way the stop was found.
        if (properties['narrowedByRoutes']) {
            known.push('narrowed');
        }
        if (known.length > 0) return known;
    }
    return datasetName ? strategiesForCode(datasetName) : [];
}

type MatchInfoProps = {
    properties: { [k: string]: any }
    geometry: Geometry | undefined
    reportRegion: string
    datasetName?: string
    idTags?: { [k: string]: number }
    showRouteMap: boolean
}
function MatchInfo({ datasetName, properties, geometry, idTags, reportRegion, showRouteMap }: MatchInfoProps) {

    const [loading, setLoading] = useState(false);

    const name = properties?.['gtfsStopName'] || properties?.['name'];
    // Older indexes group these stops under no-match and flag them only in the detail.
    const noPublicService = datasetName === 'nps' || properties.noPublicService === true;

    //@ts-ignore
    const [lon, lat] = geometry?.coordinates || [];

    const gtfsFeatures = useMemo(() => getGtfsFeatures(properties), [properties]);
    const gtfsStopIds = useMemo(() => {
        if (gtfsFeatures.length > 1) {
            return gtfsFeatures.map((f: any) => f.id).filter(Boolean);
        }
        return properties.gtfsStopId ? [properties.gtfsStopId] : [];
    }, [gtfsFeatures, properties.gtfsStopId]);
    
    const routes = useMemo(() => parseJsonSafe(properties['gtfsRoutes'], null), [properties]);
    const routeIdList = useMemo(() => {
        const stripDir = (id: string) => id.replace(/ d-?\d+$/, '');
        if (routes) return [...new Set(Object.keys(routes).map(stripDir))];
        const allRouteIds = new Set<string>();
        for (const f of gtfsFeatures as any[]) {
            if (f.gtfsRoutes) {
                for (const id of Object.keys(f.gtfsRoutes)) allRouteIds.add(stripDir(id));
            }
        }
        return [...allRouteIds];
    }, [routes, gtfsFeatures]);

    if (import.meta.env.DEV) {
        console.log('render selection', {
            name,
            lonLat: [lon, lat],
            idTags,
            gtfsFeatures,
            osmFeatures: parseJsonSafe(properties['osmFeatures'], []),
            routes,
            propertyKeys: Object.keys(properties)
        });
    }

    const routeTypes = properties.gtfsRouteTypes;

    const gtfsLi = gtfsFeatures.map((f: any) => {
        const gtfsRoutes = f.gtfsRoutes;
        return (
            <li key={f.id}>
                <span>{f.id}</span>
                {f.code && <span> code: {f.code}</span>}

                <div>
                    {gtfsRoutes && <div className="routes"><b>Routes: </b>
                        {Object.entries(gtfsRoutes || {}).map(([routeId, _route]) =>
                            <span key={routeId}>{routeId} </span>
                        )}
                    </div>}
                </div>

            </li>
        );
    });

    const markersGtfs = gtfsFeatures.map((f: any, i: number) =>
        <HtmlMapMarker key={f.id} name={"gtfs " + letterCode(i)} lon={f.lon} lat={f.lat} />);

    const matched = !!datasetName && CATEGORIES[datasetName]?.group === 'matched';
    const osmPoints = useMemo(() => {
        if (!matched) return [];
        const features = parseJsonSafe<OsmFeatureRef[]>(properties['osmFeatures'], []);
        return features
            .filter(f => f.lon != null && f.lat != null)
            .map(f => ({ lon: f.lon!, lat: f.lat! }));
    }, [properties, matched]);

    const matchLabel = noPublicService ? 'No public service' : datasetName && CATEGORIES[datasetName]?.label;
    const strategies = noPublicService ? [] : strategiesOf(properties, datasetName);
    const roleWarnings = parseJsonSafe<StationRoleWarning[]>(properties.stationRoleWarnings, []);

    const matchDetails = noPublicService ? <NoPublicServiceInfo claims={properties.noPublicServiceClaims} /> : <>
        {strategies.length > 0 && <div className="match-strategies">
            {strategies.map(key => {
                const s = STRATEGIES.find(s => s.key === key)!;
                return <span className="match-type-tag" key={key} title={s.help}>{s.label}</span>;
            })}
        </div>}

        {roleWarnings.map(({ area, station, role }) =>
            <div className="station-role-warning" key={area + '/' + station}>
                <b>Check the OSM member role.</b>{' '}
                Stop area <a href={osmFeatureUrl(area)} target="_blank" rel="noopener noreferrer">{area}</a>{' '}
                lists station <a href={osmFeatureUrl(station)} target="_blank" rel="noopener noreferrer">{station}</a>{' '}
                with role <code>{role}</code>. Check whether the member represents the station or a vehicle stop.
            </div>
        )}

        {/* Where the IR writes this stop, and why it writes it at its own coordinates when it
            does. The osm-matches view moves a stop's marker onto its anchor, so a marker
            that did not move
            means either "anchored exactly here" or "refused" -- and only this says which. */}
        {properties['osmAnchor'] && <div className={'anchor-verdict'}>
            Anchored at{' '}
            <a href={osmFeatureUrl(properties['osmAnchor'])} target={'_blank'} rel={'noreferrer'}>
                {properties['osmAnchor']}
            </a>
        </div>}
        {properties['notAnchored'] && <div className={'anchor-verdict not-anchored'}>
            <b>Not anchored</b> — {NOT_ANCHORED_REASON[properties['notAnchored']]
                || properties['notAnchored']}
            {', so it keeps its feed position'}
        </div>}

        {/* Beside the verdict it acts on. The switch is the report's own, so the map can be
            flipped while a stop is open rather than by going back to the dataset list and
            losing your place; here the line above it says where this stop's marker would go,
            or why it would not move. It draws nothing when the report has no anchors. */}
        <div className="selection-view-options">
            <OsmMatchesSwitch />
        </div>

        {/* Both outcomes, not just the interesting one. A panel that speaks only when a
            stop dissolves leaves silence meaning either "left whole" or "this build does
            not show it", and those are not the same answer. */}
        {properties['notDissolved'] &&
            <div className="dissolving-plan not-dissolved">
                <div><b>Left whole</b> — considered for dissolution and declined:
                    {' '}<span title={properties['notDissolved']}>
                        {NOT_DISSOLVED_REASON[properties['notDissolved']] || properties['notDissolved']}
                    </span></div>
            </div>}
        {/* Virtual stop dissolution. The stop is unaltered and still matched by whatever tier
            matched it; this shows what happened to its visits, or what could.

            The report speaks in two tenses and so does this: `dissolving` is a run that dealt
            the stop's visits, `dissolvable` one that measured and acted on nothing — a feed
            whose report says `analysis`, which is asked for per feed rather than opted out
            of. A feed with neither says `off` and carries no marks at all. */}
        {(properties['dissolving'] || properties['dissolvable']) && (() => {
        const applied = !!properties['dissolving'];
        const parts = applied ? properties['dissolvesToParts'] : properties['wouldDissolveToParts'];
        return <div className={cls('dissolving-plan', !applied && 'not-applied')}>
            <div><b>{applied ? 'Dissolved' : 'Could be dissolved'}</b>
                {applied
                    ? <span> — its departures are dealt to the places it stands for; the stop
                        itself keeps its id and holds whatever no place could take</span>
                    : <span> — dissolution is in analysis for this feed, so the same pass ran
                        and nothing was done to it</span>}</div>
            {parts && (() => {
                const partIds = parseJsonSafe<string[]>(parts, []) as string[];
                // A minted id is the stop's own id plus the OSM feature it stands at; a
                // re-pointed one is a stop the feed already has. The two look different
                // because they are different: only the first is invented.
                //
                // The whole prefix, not the separator alone. Feed ids are free-form and do
                // contain '#' -- this app encodes it in the URL hash for that reason -- so a
                // contains-test would tell a mapper that their own stop `STN#3` exists only
                // in the published data.
                const mintedPrefix = `${properties['gtfsStopId']}#`;
                const minted = partIds.filter(p => p.startsWith(mintedPrefix));
                const repointed = partIds.filter(p => !p.startsWith(mintedPrefix));
                return <>
                    {repointed.length > 0 && <>
                        <div>{applied ? 'Visits dealt to' : 'Visits would be dealt to'} the stops
                            this feed already names as its parts:</div>
                        <ul>{repointed.map(part => <li key={part}><b>{part}</b></li>)}</ul>
                    </>}
                    {minted.length > 0 && <>
                        <div>{applied ? 'Split into' : 'Would be split into'} places the feed
                            never named — these ids exist only in the published data, not in
                            the feed:</div>
                        <ul>{minted.map(part => <li key={part}><b>{part}</b></li>)}</ul>
                    </>}
                </>;
            })()}
        </div>;
        })()}

        <DatasetHelp datasetName={datasetName} />
        <MatchArrowLayer gtfsLon={lon} gtfsLat={lat} osmPoints={osmPoints} visible={matched} />
    </>;

    return (<div>
        <h2>{name}{matchLabel && <span className="match-type-tag">{matchLabel}</span>}</h2>
        {matchDetails}

        {gtfsFeatures.length === 1 && <div>
            <div>GTFS stop ID: <b>{properties.gtfsStopId}</b></div>
            <div>GTFS stop code: {properties.gtfsStopCode ? <b>{properties.gtfsStopCode}</b> : <i>N/A</i>}</div>
            {/* The bay the feed says this is, from its own platform_code field. Shown only
                when there is one: most stops are not bays, and a row of N/A on every one of
                them says nothing. */}
            {properties.gtfsPlatformCode &&
                <div>Platform code: <b>{properties.gtfsPlatformCode}</b></div>}
        </div>}

        {gtfsFeatures.length > 1 && <div>
            <h4>GTFS Features</h4>
            <ol type="A">
                {gtfsLi}
            </ol>
            {markersGtfs}
        </div>}

        <RouteList key={reportRegion} reportRegion={reportRegion} routeIds={routeIdList} routeTypes={routeTypes} gtfsStopIds={gtfsStopIds} showRouteMap={showRouteMap} />

        {!noPublicService && <>
            <div className={"edit-actions"}>
                <AddOsmStopController id={properties.gtfsStopId} code={properties.gtfsStopCode} routeTypes={routeTypes} {...{ name, idTags }} />
            </div>
            {loading && <div>Loading OSM data...</div>}
            <OsmElements setLoading={setLoading} properties={properties} idTags={idTags} parentLonLat={[lon, lat]}
                matched={matched} />
        </>}

    </div>)
}

function NoPublicServiceInfo({ claims }: { claims?: string }) {
    const evidence = parseJsonSafe<{ matchedTag: Record<string, string> } | null>(claims, null);
    const matchedTags = Object.entries(evidence?.matchedTag ?? {});
    return <>
        <p>Every scheduled call prohibits both pickup and drop-off.</p>
        {matchedTags.length > 0 ? <>
            <h4>Matched by GTFS stop ID or code</h4>
            <p>The matcher ignores this match for passenger service and keeps the stop at its GTFS position.</p>
            <ul>
                {matchedTags.map(([id, tag]) => <li key={id}>
                    <a href={osmFeatureUrl(id)} target="_blank" rel="noopener noreferrer">{id}</a>{' '}
                    <code style={{ whiteSpace: 'break-spaces', overflowWrap: 'anywhere' }}>{tag}</code>
                </li>)}
            </ul>
        </> : <p>No OSM feature matched by GTFS stop ID or code.</p>}
    </>;
}

/**
 * The store's elements, and the revision they were read at.
 *
 * The revision is what the subscription compares: the elements array is mutated in place, so
 * a snapshot of it never differs and neither a re-render nor a memo keyed on it would ever
 * fire. Anything derived from the elements takes the revision as its dependency.
 */
function useOsmFeatures() {
    const revision = useSyncExternalStore(
        (sub) => OSM_DATA.subscribe(sub),
        () => OSM_DATA.revision
    );
    return { elements: OSM_DATA.elements, revision };
}

function getGtfsFeatures(properties: { [k: string]: any }) {
    if (properties.gtfsFeatures) {
        return parseJsonSafe(properties.gtfsFeatures, []);
    }

    return [{
        id: properties.gtfsStopId,
        code: properties.gtfsStopCode,
        lon: properties.lon,
        lat: properties.lat
    }];
}

type TagActionsT = {
    setName: [string, string];
    setId?: [string, string];
    setCode?: [string, string];
}

interface OsmElementsProps {
    properties: { [k: string]: any };
    idTags?: { [k: string]: number };
    parentLonLat: [number, number];
    setLoading?: (loading: boolean) => void;
    matched: boolean;
}
function OsmElements({ properties, idTags, parentLonLat, setLoading, matched }: OsmElementsProps) {

    const osmFeatures = useMemo(() => parseJsonSafe<OsmFeatureRef[]>(properties['osmFeatures'], []), [properties]);
    const idTagsStatistics = idTags || {};
    const name = properties?.['gtfsStopName'] || properties?.['name'];
    const tagActions: TagActionsT = { setName: ['name', name] as [string, string] };
    const gtfsIdTag = Object.entries(idTagsStatistics).map(([k, _]) => k).filter(k => k !== 'name')[0] || 'ref:gtfs';
    if (properties.gtfsStopId) tagActions.setId = [gtfsIdTag, properties.gtfsStopId] as [string, string];
    if (properties.gtfsStopCode && properties.gtfsStopCode != 'null' && properties.gtfsStopCode.length > 0)
        tagActions.setCode = [gtfsIdTag, properties.gtfsStopCode] as [string, string];

    const [highlightId, setHighlightId] = useState<string | null>(null);
    // Follows the selected stop: the panel is not keyed by it, so a `useState` initialiser
    // would freeze this at whichever stop was opened first -- and then a no-match stop, the
    // one whose surroundings matter most, would open with the list collapsed.
    const [hideSurroundOsm, setHideSurroundOsm] = useState(matched);
    useEffect(() => setHideSurroundOsm(matched), [properties['gtfsStopId'], matched]);

    const handleHover = useCallback((id: string, hover: boolean) => {
        // Clear only our own highlight id
        setHighlightId((activeHl) => hover ? id : (activeHl === id ? null : activeHl));
    }, [setHighlightId]);

    const { elements: allOsmFeatures, revision: osmRevision } = useOsmFeatures();

    const missingOsmFeatures = useMemo(() => {
        const seenIds = new Set<string>();
        const featuresToLoad = osmFeatures
            .filter(f => !OSM_DATA.getByNWRId(f.id))
            .filter(f => !seenIds.has(f.id) && seenIds.add(f.id));
        
        import.meta.env.DEV &&
            console.log('Update osm features to load', featuresToLoad.length);

        return featuresToLoad;

    }, [osmFeatures, osmRevision]);

    useEffect(() => {
        if (missingOsmFeatures.length > 0) {
            const nodes = missingOsmFeatures.filter(f => f.id[0] === 'n').map(f => f.id.substring(1));
            const ways = missingOsmFeatures.filter(f => f.id[0] === 'w').map(f => f.id.substring(1));

            const relations = missingOsmFeatures.filter(f => f.id[0] === 'r').map(f => f.id.substring(1));

            (async () => {
                if (import.meta.env.DEV) {
                    console.log('Loading OSM data');
                }

                setLoading?.(true);

                await OSM_QUERY_QUEUE.queryDataByIds(nodes, ways, relations);

                const tiles = missingOsmFeatures
                    .filter(f => f.lat != null && f.lon != null)
                    .map(f => getTileXYZ(f.lat!, f.lon!, 16))
                    .filter((f, inx, arr) => arr.findIndex(t => t.x === f.x && t.y === f.y) === inx);

                await OSM_QUERY_QUEUE.queryStopsForTiles(tiles);

                setLoading?.(false);
            })();
        }
    }, [missingOsmFeatures, setLoading]);

    // What else is here, nearest first: the list is read outwards from the stop, and OSM's
    // own order carries no meaning at all. One distance per element, because the radius and
    // the ordering are the same question and asking it twice is how the two come to
    // disagree. An element with no position is kept for its tags and sorts last: an unknown
    // distance is not a short one.
    //
    // Memoised on the store's revision, not on its array: the elements are mutated in place,
    // so a memo keyed on them would compute once over an empty store and keep that answer for
    // the whole selection -- the Overpass response would arrive and change nothing.
    const overpassElements = useMemo(() => allOsmFeatures
        .filter(e => e.tags && Object.keys(e.tags).length > 0)
        .filter(ovp => !osmFeatures.some(f => f.id === `${ovp.type[0]}${ovp.id}`))
        .map(e => {
            const elLL = OSM_DATA.getLonLat(e);
            return {
                element: e,
                distance: elLL
                    ? getDistanceLonLat(elLL, parentLonLat as [number, number])
                    : Number.POSITIVE_INFINITY,
            };
        })
        .filter(({ distance }) => distance < 500 || distance === Number.POSITIVE_INFINITY)
        .sort((a, b) => a.distance - b.distance)
        .map(({ element }) => element),
        [allOsmFeatures, osmRevision, osmFeatures, parentLonLat[0], parentLonLat[1]]);

    const osmMapElements = overpassElements.map((f: any) => {
        const lonLat = OSM_DATA.getLonLat(f);
        if (!lonLat) return null;
        return <HtmlMapMarker key={f.id}
            className={cls(highlightId === `${f.type[0]}${f.id}` && 'highlight')}
            name={f.id} lon={lonLat[0]} lat={lonLat[1]} />
    });

    const markersOsm = osmFeatures.map((f, i) => {
        const updF = OSM_DATA.getByNWRId(f.id);
        const lonLat: [number, number] | [null, null] = updF
            ? OSM_DATA.getLonLat(updF) ?? (f.lon != null && f.lat != null ? [f.lon, f.lat] : [null, null])
            : (f.lon != null && f.lat != null ? [f.lon, f.lat] : [null, null]);

        return <HtmlMapMarker key={f.id} name={"osm " + letterCode(i)} lon={lonLat[0] ?? NaN} lat={lonLat[1] ?? NaN}
            className={cls(highlightId === f.id && 'highlight')}
        />
    });

    const osmLi = osmFeatures.map((f) =>
        <OsmListElement key={f.id} f={f}
            mouseEvents={{ onHoverUpdate: handleHover.bind(undefined, f.id) }}
            {...{ parentLonLat, tagActions }}
        />
    );

    const overpassLi = overpassElements.filter((f: any) => f.id > 0).map((f: any) => {
        const id = f.type[0] + f.id;
        return <OsmListElement key={id} f={{ ...f, id }}
            mouseEvents={{ onHoverUpdate: handleHover.bind(undefined, id) }}
            {...{ parentLonLat, tagActions }}
        />
    });

    const newOverpassLi = overpassElements.filter((f: any) => f.id < 0).map((f: any) => {
        const id = f.type[0] + f.id;
        return <OsmListElement key={id} f={{ ...f, id }} editDefault={true}
            mouseEvents={{ onHoverUpdate: handleHover.bind(undefined, id) }}
            {...{ parentLonLat, tagActions }}
        />
    });

    return (
        <div>
            {newOverpassLi.length > 0 && <>
                <h4>New OSM Features</h4>
                <div><i>These features were just created</i></div>
                <ul>
                    {newOverpassLi}
                </ul>
            </>}

            <h4>OSM Features</h4>
            {idTagsStatistics &&
                <details><summary className="cursor-pointer">Id or Code osm tags</summary>
                    <ul>{Object.entries(idTagsStatistics)
                        .map(([tag, count]) => <li key={tag}><b>{tag}</b> ({count})</li>)}</ul>
                </details>
            }
            <ol type="A">
                {osmLi}
            </ol>

            {overpassElements.length > 0 && <>
                <h4>Surrounding OSM Features
                    <label className="hide-label">
                        Hide <input type="checkbox" checked={hideSurroundOsm}
                            onChange={(e) => setHideSurroundOsm((e.target as HTMLInputElement).checked)} />
                    </label>
                </h4>
                {!hideSurroundOsm && <>
                <div><i>These features were not considered as match candidates during server matching</i></div>
                <ul>
                    {overpassLi}
                </ul>
                </>}
            </>}

            {markersOsm}
            {!hideSurroundOsm && osmMapElements}
        </div>
    )
}

export type HtmlMouseEventsHandlers = {
    onClick?: () => void;
    onMouseEnter?: () => void;
    onMouseLeave?: () => void;
};

export type MouseEventsHandlers = {
    onClick?: () => void;
    onHoverUpdate?: (hover: boolean) => void;
}

type OsmListElementProps = {
    f: OsmFeatureRef;
    parentLonLat: [number, number];
    editDefault?: boolean;
    tagActions?: TagActionsT;
    mouseEvents?: MouseEventsHandlers
};

function OsmListElement({ f, editDefault, parentLonLat, tagActions, mouseEvents }: OsmListElementProps) {

    const [edit, setEdit] = useState(editDefault || false);
    const [version, setVersion] = useState(0);
    const [warnExpanded, setWarnExpanded] = useState(false);

    // A relation used to be linked as a way here — the id's first letter is n, w or r.
    const type = nwrType(f.id);
    const idn = f.id.slice(1);

    const { onClick, onHoverUpdate } = mouseEvents || {};
    const mouseEventsHandler: HtmlMouseEventsHandlers = {};

    if (onClick) {
        mouseEventsHandler.onClick = () => onClick?.();
    }

    if (onHoverUpdate) {
        mouseEventsHandler.onMouseEnter = () => onHoverUpdate?.(true);
        mouseEventsHandler.onMouseLeave = () => onHoverUpdate?.(false);
    }

    const name = f.tags.name;

    const osmUrl = osmFeatureUrl(f.id);
    const osmHref = <a target="_blank" href={osmUrl}>{f.id}</a>;

    const osmFeature = OSM_DATA.getByTypeAndId(type, +idn);

    // Resolve lon/lat: prefer OSM_DATA lookup (handles ways/relations),
    // fall back to f.lon/f.lat from the report data
    const featureLonLat: LonLatOrNull = osmFeature
        ? OSM_DATA.getLonLat(osmFeature) ?? (f.lon != null && f.lat != null ? [f.lon, f.lat] : [null, null])
        : (f.lon != null && f.lat != null ? [f.lon, f.lat] : [null, null]);

    const tags = osmFeature?.tags || f.tags;
    // Compare the fetched data, before any local edits, with the report snapshot.
    const fetchedTags = osmFeature && (OSM_DATA.changes.find(change =>
        change.element.type === osmFeature.type && change.element.id === osmFeature.id
    )?.original.tags || osmFeature.tags);
    const versionWarningKeys = new Set(fetchedTags && +idn > 0
        ? [...new Set([...Object.keys(f.tags), ...Object.keys(fetchedTags)])]
            .filter(key => f.tags[key] !== fetchedTags[key])
        : []);

    const handleTagsChange = useCallback((tags: { [k: string]: string }) => {

        if (!osmFeature) {
            return;
        }

        OSM_DATA.setElementTags(tags, osmFeature);
    }, [osmFeature]);

    const handleSetName = useCallback(() => {
        const [key, value] = tagActions?.setName || [];
        import.meta.env.DEV && console.log('SetName', key, value);
        tagActions?.setName && handleTagsChange({ ...tags, [key!]: value! });
        setVersion(v => v + 1);
    }, [handleTagsChange, tags, tagActions, setVersion]);

    const handleSetId = useCallback(() => {
        const [key, value] = tagActions?.setId || [];
        import.meta.env.DEV && console.log('SetId', key, value);
        tagActions?.setId && handleTagsChange({ ...tags, [key!]: value! });
        setVersion(v => v + 1);
    }, [handleTagsChange, tags, tagActions, setVersion]);

    const handleSetCode = useCallback(() => {
        const [key, value] = tagActions?.setCode || [];
        import.meta.env.DEV && console.log('SetCode', key, value);
        tagActions?.setCode && handleTagsChange({ ...tags, [key!]: value! });
        setVersion(v => v + 1);
    }, [handleTagsChange, tags, tagActions, setVersion]);

    const handleMove = useCallback((lonLat: number[]) => {
        if (!osmFeature) {
            return;
        }

        OSM_DATA.setNodeLatLng({ lng: lonLat[0], lat: lonLat[1] }, osmFeature);
    }, [osmFeature]);

    const { selection } = useContext(SelectionContext);
    const reportRegion = selection?.reportRegion;

    const alreadyMatchWarning = f.mtch && f.mtch.length > 0 && <>
        <div className={'warning cursor-pointer'} onClick={() => setWarnExpanded(!warnExpanded)}>
            <i>&#9888; </i>
            <span>This OSM Element is already matched to another gtfs feature</span>
        </div>
        {
            warnExpanded && <ul>{
                // GTFS ids are free-form UTF-8: a `#` truncates the link and a `/`
                // is cut by parseSelectionHash's [^/]+, same as the hash writer in
                // app.tsx that already encodes.
                f.mtch.map((m: string) => {return (<li key={m}><a href={`/#/match-report/${reportRegion}/selection/stop/${encodeURIComponent(m)}`}>{m}</a></li>)})
            }
            </ul>
        }
    </>

    const distance = featureLonLat[0] != null && featureLonLat[1] != null
        ? getDistanceLonLat(parentLonLat, featureLonLat as LonLatTuple)
        : NaN;
    const distanceInfo = parentLonLat[0] && parentLonLat[1] &&
        <span>
            ({distance.toFixed(1)}m)
        </span>;

    return <li key={f.id} className="osm-list-item" {...mouseEventsHandler}>
        <b>{name} </b>
        <div>
            {osmHref} {distanceInfo}
            <SpanSpacer w={'10px'} />
            <LocateMe lonlatFeature={{lon: featureLonLat[0], lat: featureLonLat[1]}} />
            <SpanSpacer w={'10px'} />
            <span>
                <label>Edit</label><input type="checkbox" checked={edit}
                    onChange={(e) => setEdit((e.target as HTMLInputElement).checked)} />
            </span>
        </div>
        {alreadyMatchWarning}

        {
            !(edit && osmFeature) ?
                <TagsTable tags={tags}
                    versionWarningKeys={versionWarningKeys}
                    importantTagKeysRegex={importantTagsRg}
                    importantTagValuesRegex={importantTagsRg}
                /> :
                <TagEditor key={'tags_' + f.id + '_' + version} tags={tags}
                    tagsOriginal={f.tags} onChange={handleTagsChange}
                    versionWarningKeys={versionWarningKeys}
                    importantTagKeysRegex={importantTagsRg}
                    importantTagValuesRegex={importantTagsRg} >

                    <div className={"tag-edit-actions"}>
                        {tagActions?.setName && <button onClick={handleSetName}>Set Name</button>}
                        {tagActions?.setId && <button onClick={handleSetId}>Set Id</button>}
                        {tagActions?.setCode && <button onClick={handleSetCode}>Set Code</button>}
                        <MoveController onMove={handleMove} />
                    </div>
                </TagEditor>
        }
    </li>
}

function SpanSpacer({ w }: { w: string }) {
    return <span style={{ display: 'inline-block', width: w }} />
}

// datasetName is the index.tsv `kind` 3-letter code (or `status_detailed` for older reports).
function DatasetHelp({ datasetName }: { datasetName?: string }) {
    const help = datasetName ? CATEGORIES[datasetName]?.help : undefined;
    return help ? <p><i>{help}</i></p> : null;
}


type TagsTableProps = {
    versionWarningKeys?: Set<string>;
    tags: {
        [k: string]: string
    },
    importantTagKeysRegex?: RegExp;
    importantTagValuesRegex?: RegExp;
}
function TagsTable({ tags, versionWarningKeys, importantTagKeysRegex, importantTagValuesRegex }: TagsTableProps) {

    const rows = Object.entries(tags).map(([k, v]) => {
        const versionWarning = versionWarningKeys?.has(k);
        return <tr key={k} className={versionWarning ? 'version-warning' : undefined}>
            <td className={importantTagKeysRegex?.test(k) ? 'important' : ''}>{k}</td>
            <td className={importantTagValuesRegex?.test(v) ? 'important' : ''}>{v}</td>
            <td>{versionWarning && <TagVersionWarning />}</td>
        </tr>;
    });

    return <table className={'tags-table'}>
        <tbody>
            {rows}
        </tbody>
    </table>
}


function parseJsonSafe<T>(json: string | undefined, defValue: T): T {
    if (json) {
        try {
            return JSON.parse(json);
        }
        catch (e) {
            console.warn(e);
        }
    }

    return defValue;
}

function letterCode(i: number) {
    return (ABC[i / ABC.length - 1] || '') + ABC[i % ABC.length];
}
