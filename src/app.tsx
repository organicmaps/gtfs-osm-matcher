import { createContext } from 'preact';

import type { Map, MapGeoJSONFeature } from 'maplibre-gl';
import type { LayerControls } from './map/layers-controls';

import './app.css'
import { createMap } from './map/map';
import { useEffect, useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { MatchReportSelector } from './uielements/report-selector';
import { SelectionInfo } from './uielements/selection-info';
import { MapTools } from './uielements/map-tools';
import { parseUrlReportRegion, parseSelectionHash, useHashRoute } from './uielements/routing';
import { cls } from './uielements/cls';
import { OSM_DATA } from './services/OSMData';
import { Changes } from './uielements/editor/changes';
import { RoutesTab } from './uielements/routes-tab';
import { useSyncExternalStore } from 'preact/compat';

export type MapContextT = {
  map: Map,
  loaded: Promise<Map>,
  layerControls: LayerControls
}

export const MapContext = createContext<MapContextT | undefined>(undefined);

export type SelectionT = {
  feature: MapGeoJSONFeature,
  datasetName?: string,
  reportRegion?: string,
  idTags?: { [k: string]: number },
  [k: string]: any
}

export type SelectionSourceT = 'map-click' | 'report-reset' | 'app-init' | 'url-hash';

export type SelectionContextT = {
  selection: SelectionT | null;
  selectionSource: SelectionSourceT;
  updateSelection: (newSelection: SelectionT, eventSource: SelectionSourceT) => void;
  onReportSelect: (reportRegion: string | null) => void;
  openRoute: (reportRegion: string, routeId: string) => void;
};

const restorePanel = () =>
  document.getElementById('content-area')?.classList.remove('minimized-panel');
const togglePanel = () =>
  document.getElementById('content-area')?.classList.toggle('minimized-panel');

type SidePanelNavProps = {
  reportRegion: string | undefined;
  selection: SelectionT | null;
  activeTab: 'report' | 'routes' | 'selection' | 'changes';
  setActiveTab: (tab: 'report' | 'routes' | 'selection' | 'changes') => void;
  onBackToReports: () => void;
}

function SidePanelNav({ reportRegion, selection, activeTab, setActiveTab, onBackToReports }: SidePanelNavProps) {

  const anyOsmChanges = useSyncExternalStore<boolean>(
    (sub) => OSM_DATA.subscribe(sub), 
    () => OSM_DATA.listChanges().length > 0
  );

  return (
    <div className={'report-nav'}>
      {(reportRegion || anyOsmChanges) && <>
        <a className={'no-decoration'} onClick={() => { restorePanel(); onBackToReports(); }} href="#/">All reports</a>
        <span className={'tab-sep'}>|</span>
      </>}
      {reportRegion && <>
        <span className={cls('tab', activeTab === 'report' && 'tab-active')}
          onClick={() => { restorePanel(); setActiveTab('report'); }}>Report</span>
        <span className={'tab-sep'}>|</span>
        <span className={cls('tab', activeTab === 'routes' && 'tab-active')}
          onClick={() => { restorePanel(); setActiveTab('routes'); }}>Routes</span>
        <span className={'tab-sep'}>|</span>
      </>}
      {selection && <>
        <span className={cls('tab', activeTab === 'selection' && 'tab-active')}
          onClick={() => { restorePanel(); setActiveTab('selection'); }}>Selection</span>
        <span className={'tab-sep'}>|</span>
      </>}
      {anyOsmChanges && <>
        <span className={cls('tab', activeTab === 'changes' && 'tab-active')}
          onClick={() => { restorePanel(); setActiveTab('changes'); }}>OSM Changes</span>
        <span className={'tab-sep'}>|</span>
      </>}
      <span className={'minimize-toggle'} onClick={togglePanel}>
        <span className={'label-minimize'}>Minimize</span>
        <span className={'label-restore'}>Restore</span>
      </span>
    </div>
  );
}

export const SelectionContext = createContext<SelectionContextT>({
  selection: null,
  selectionSource: 'app-init',
  onReportSelect: () => { },
  updateSelection: () => { },
  openRoute: () => { }
});

/**
 * OSM-matches view options: re-project each stop's marker onto the OSM feature the
 * matcher anchored it to, instead of where its feed puts it. Shared between the report
 * and the selection panel — they are siblings under App, so a control wanted in both
 * cannot own its state in either.
 */
export type OsmMatchesOptionsT = {
  osmMatchesOn: boolean;
  setOsmMatchesOn: (on: boolean) => void;
  /** Whether the loaded report has any anchored stops to re-project. Published by the report,
   *  consumed by the switch, which is rendered in two places and must not offer a control that
   *  would immediately turn itself off. */
  osmMatchesAvailable: boolean;
  setOsmMatchesAvailable: (available: boolean) => void;
};

export const OsmMatchesOptionsContext = createContext<OsmMatchesOptionsT>({
  osmMatchesOn: false,
  setOsmMatchesOn: () => { },
  osmMatchesAvailable: false,
  setOsmMatchesAvailable: () => { }
});

export function App() {
  const [activeTab, setActiveTab] = useState<'report' | 'routes' | 'selection' | 'changes'>('report');
  const [routeOpenVersion, setRouteOpenVersion] = useState(0);
  const [mapContextVal, setMapContextVal] = useState<MapContextT>();
  const [selection, updateSelection] = useState<SelectionT | null>(null);
  const [selectionSource, updateSelectionSource] = useState<SelectionSourceT>('app-init');
  // Shared with the selection panel, which is the report's sibling rather than its child.
  const [osmMatchesOn, setOsmMatchesOn] = useState(false);
  const [osmMatchesAvailable, setOsmMatchesAvailable] = useState(false);

  // A region with no anchors, or the report list, leaves nothing to show on osm matches -- and
  // the switch outlives both, so it is cleared here rather than by whichever component noticed.
  useEffect(() => {
    if (!osmMatchesAvailable && osmMatchesOn) setOsmMatchesOn(false);
  }, [osmMatchesAvailable, osmMatchesOn]);

  // Memoised: a fresh object here force-renders every consumer on every App render, and
  // both consumers are whole panels.
  const osmMatchesOptions = useMemo(
    () => ({ osmMatchesOn, setOsmMatchesOn, osmMatchesAvailable, setOsmMatchesAvailable }),
    [osmMatchesOn, osmMatchesAvailable]);

  const selectionContext: SelectionContextT = {
    selection,
    updateSelection: (selection, source) => {
      updateSelection(selection);
      updateSelectionSource(source);
      setActiveTab('selection');
    },
    selectionSource,
    onReportSelect: (_r: string | null) => {
      updateSelection(null);
      updateSelectionSource('report-reset');
      setActiveTab('report');
      window.dispatchEvent(new Event('ShouldUpdateBounds'));
    },
    openRoute: (reportRegion, routeId) => {
      window.location.hash = `#/match-report/${reportRegion}/selection/route/${encodeURIComponent(routeId)}`;
      // Clicking the same link is an action even when the URL does not change.
      setRouteOpenVersion(version => version + 1);
      setActiveTab('routes');
      restorePanel();
    }
  }

  useEffect(() => {
    setMapContextVal(createMap("map-view"));
  }, []);

  useLayoutEffect(() => {
    // Replaying a restored selection can overwrite a newer browser navigation.
    if (selectionSource !== 'map-click' || !selection?.reportRegion) return;
    const { gtfsStopId, gtfsFeatures, id } = selection.feature.properties;
    const cluster = gtfsFeatures && JSON.parse(gtfsFeatures);
    const stopId = gtfsStopId || cluster?.[0]?.id || id;
    const reportHash = `#/match-report/${selection.reportRegion}`;
    window.location.hash = stopId ? `${reportHash}/selection/stop/${encodeURIComponent(stopId)}` : reportHash;
  }, [selection, selectionSource]);

  const reportRegion = useHashRoute(parseUrlReportRegion);
  const hashSelection = useHashRoute(parseSelectionHash);

  // Browser navigation can switch feeds without going through onReportSelect.
  useLayoutEffect(() => {
    if (selection && selection.reportRegion !== reportRegion) {
      updateSelection(null);
      updateSelectionSource('report-reset');
      setActiveTab(tab => tab === 'selection' ? 'report' : tab);
    }
  }, [reportRegion]);

  // Browser navigation opens Routes once per URL selection. Explicit link clicks
  // also increment routeOpenVersion so the same URL can be opened again.
  useEffect(() => {
    if (hashSelection?.kind === 'route') {
      setActiveTab('routes');
    }
  }, [reportRegion, hashSelection?.kind, hashSelection?.id]);

  return (
    <>
      <MapContext value={mapContextVal} >
        <SelectionContext value={selectionContext} >
          <OsmMatchesOptionsContext value={osmMatchesOptions} >
            <div id="content-area">
              <div id="side-panel" className={cls(reportRegion && 'slim', activeTab === 'routes' && reportRegion && 'routes-panel')}>
                <SidePanelNav
                  reportRegion={reportRegion}
                  selection={selection}
                  activeTab={activeTab}
                  setActiveTab={setActiveTab}
                  onBackToReports={() => selectionContext.onReportSelect(null)}
                />

                <div className={cls(activeTab !== 'selection' && 'tab-hidden')}>
                  <SelectionInfo selection={selection} showRouteMap={activeTab !== 'routes'} />
                </div>

                <div className={cls(!reportRegion && 'report-list-tab', activeTab !== 'report' && 'tab-hidden')}>
                  <MatchReportSelector onSelectReport={selectionContext.onReportSelect} />
                </div>

                <div className={cls('routes-tab-panel', activeTab !== 'routes' && 'tab-hidden')}>
                  {reportRegion && <RoutesTab key={reportRegion} reportRegion={reportRegion}
                    active={activeTab === 'routes'} routeOpenVersion={routeOpenVersion} />}
                </div>

                <div className={cls(activeTab !== 'changes' && 'tab-hidden')}>
                  <Changes osmData={OSM_DATA} region={reportRegion} />
                </div>

              </div>
              <div id="map-container">
                <MapTools />
                <div id="map-view"></div>
              </div>
            </div>
          </OsmMatchesOptionsContext>
        </SelectionContext>
      </MapContext>
    </>
  )
}
