import '@northstarxyzz/coverflow/style.css';
import 'leaflet/dist/leaflet.css';
import { Coverflow, type CoverflowItem, type CoverflowOptions } from '@northstarxyzz/coverflow';
import { unsupportedFormatBadge } from './badges.js';
import { createCover, hashString } from './cover.js';
import { openCoverLightbox } from './lightbox.js';
import type { AlbumMapHandle, AlbumMapPlacement } from './map.js';
import {
  player,
  type PlayerTrack,
  type QueueNotice,
  type QueuePageFetcher,
} from './player.js';
import {
  createQueueSource,
  QUEUE_REFILL_THRESHOLD,
  type QueueSourceDescriptor,
} from './queueSource.js';
import {
  isFilterMode,
  isSortKey,
  isSortOrder,
  MAX_RANDOM_SEED,
  type AboutResponse,
  type AlbumPdf,
  type AlbumSummary,
  type ArtistFacet,
  type FilterMode,
  type GenreFacet,
  type PinItem,
  type PlaylistSummary,
  type PlaylistTrack,
  type SearchFallback,
  type SessionResponse,
  type SortKey,
  type SortOrder,
  type StatusResponse,
  type Track,
  type TrackSummary,
  type TracksResponse,
} from '../shared/types.js';
import {
  SEARCH_FIELDS,
  type SearchField,
} from '../shared/searchFields.js';
import { artistSegments, foldAlnum, foldSearch, regionKey } from '../shared/text.js';
import {
  parseSearchQuery,
  parseSearchQueryDetailed,
  type SearchNode,
} from '../shared/searchQuery.js';
import { isPlaylistId } from '../shared/urlKeys.js';
import { api, setUnauthorizedHandler } from './api.js';
import { $, el } from './dom.js';
import {
  parseSearchHistory,
  rememberSearch,
  SEARCH_HISTORY_KEY,
} from './searchHistory.js';
import {
  insertSearchField as insertFieldIntoQuery,
  insertSearchOperator,
  insertWholeWord,
  type SearchFieldInsertion,
  type SearchOperator,
} from './searchFieldInsert.js';
import { shareLink, type ShareOutcome } from './share.js';
import { buildTrackSections, sectionCoverKey } from './trackSections.js';
import { loadPages } from './pageLoader.js';
import { trackTitleParts } from './trackSearchLink.js';
import { appendUniqueAlbums, uniqueAlbums } from './albumPages.js';
import {
  applyCoverflowItems,
  isDuplicateCoverIdError,
  uniqueCoverflowItems,
} from './coverflowItems.js';
import {
  buildFacetGroups,
  buildFacetQuery,
  parseFacetQuery,
  parseFacetSelectionFromQuery,
  simplifyQueryClause,
  splitTopLevelAnd,
} from './facets.js';
import { linkifiedText } from './linkify.js';
import {
  albumPath,
  isAlbumPath,
  isPlaylistPath,
  parseAppPath,
  playlistPath,
} from './urlState.js';
import { showToast } from './toast.js';
import {
  acquireScreenWakeLock,
  releaseScreenWakeLock,
} from './wakeLock.js';
import {
  formatCount,
  formatDate,
  formatDateTime,
  formatDuration,
  formatTotalDuration,
} from './format.js';

const FACET_PREVIEW = 25;
const SKELETON_COUNT = 8;
const STATUS_POLL_MS = 30_000;
/** Failed status probes retry quickly, backing off to the normal interval. */
const STATUS_RETRY_MIN_MS = 2_000;
/** Live playlist/pin views refresh in the background while visible. */
const LIVE_REFRESH_MS = 60_000;
const LIVE_REFRESH_CHECK_MS = 30_000;

type SearchMode = 'albums' | 'tracks' | 'artists' | 'playlists' | 'pins';
type AlbumView = 'grid' | 'coverflow' | 'map';

const ALBUM_VIEW_KEY = 'happy-trails.album-view';

interface AlbumViewMode {
  id: AlbumView;
  label: string;
  /** Inline SVG path on a 24×24 viewBox. */
  icon: string;
}

const ALBUM_VIEW_MODES: readonly AlbumViewMode[] = [
  {
    id: 'grid',
    label: 'Grid view',
    icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  },
  {
    id: 'coverflow',
    label: 'Cover Flow view',
    icon: 'M2 8 7 5v14l-5-3zM9.5 3h5v18h-5zM22 8l-5-3v14l5-3z',
  },
  {
    id: 'map',
    label: 'World map view',
    icon: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z',
  },
];

interface State {
  selectedGenres: string[];
  genreMode: FilterMode;
  facets: GenreFacet[];
  facetByKey: Map<string, GenreFacet>;
  selectedRegions: string[];
  regionMode: FilterMode;
  regionFacets: GenreFacet[];
  regionByKey: Map<string, GenreFacet>;
  selectedSeries: string[];
  seriesFacets: GenreFacet[];
  totalAlbums: number;
  totalTracks: number;
  serieQuery: string;
  serieExpanded: boolean;
  genreQuery: string;
  genreExpanded: boolean;
  regionQuery: string;
  regionExpanded: boolean;
  q: string;
  fallback: SearchFallback | null;
  sort: SortKey;
  order: SortOrder;
  /** Random-sort seed; ignored by the other sort fields. */
  seed: number;
  searchMode: SearchMode;
  albumView: AlbumView;
  albums: AlbumSummary[];
  total: number;
  tracks: TrackSummary[];
  trackTotal: number;
  artists: ArtistFacet[];
  artistTotal: number;
  playlists: PlaylistSummary[];
  pinnedPlaylists: PlaylistSummary[];
  selectedPlaylistId: string | null;
  selectedPlaylist: PlaylistSummary | null;
  playlistTracks: PlaylistTrack[];
  playlistTotal: number;
  pins: PinItem[];
  /** Total pins before the current search filter. */
  pinTotal: number;
  /** Results per page and Play all queue window, from /api/status. */
  pageSize: number;
  /** Full-screen Cover Flow album duration, from /api/status. */
  coverflowIntervalMs: number;
  /** Recent searches kept in localStorage; 0 disables history. */
  searchHistoryLimit: number;
  playbackEnabled: boolean;
  audioStationLinkEnabled: boolean;
  screenWakeLockEnabled: boolean;
  session: SessionResponse;
  pendingPlayUrl: string | null;
  pendingPlayAction: (() => void | Promise<void>) | null;
  pendingPlayerResume: boolean;
  loginRequestedFromUrl: boolean;
  dialogShowAllTracks: boolean;
  loadedVersion: number | null;
  serverVersion: number | null;
  libraryReady: boolean;
  libraryRefreshing: boolean;
  reloadingLibrary: boolean;
}

const state: State = {
  selectedGenres: [],
  genreMode: 'any',
  facets: [],
  facetByKey: new Map(),
  selectedRegions: [],
  regionMode: 'any',
  regionFacets: [],
  regionByKey: new Map(),
  selectedSeries: [],
  seriesFacets: [],
  totalAlbums: 0,
  totalTracks: 0,
  serieQuery: '',
  serieExpanded: false,
  genreQuery: '',
  genreExpanded: false,
  regionQuery: '',
  regionExpanded: false,
  q: '',
  fallback: null,
  sort: 'added',
  order: 'desc',
  seed: 0,
  searchMode: 'albums',
  albumView: loadAlbumView(),
  albums: [],
  total: 0,
  tracks: [],
  trackTotal: 0,
  artists: [],
  artistTotal: 0,
  playlists: [],
  pinnedPlaylists: [],
  selectedPlaylistId: null,
  selectedPlaylist: null,
  playlistTracks: [],
  playlistTotal: 0,
  pins: [],
  pinTotal: 0,
  pageSize: 0,
  coverflowIntervalMs: 6_000,
  searchHistoryLimit: 50,
  playbackEnabled: false,
  audioStationLinkEnabled: false,
  screenWakeLockEnabled: false,
  session: { authenticated: false, account: null },
  pendingPlayUrl: null,
  pendingPlayAction: null,
  pendingPlayerResume: false,
  loginRequestedFromUrl: false,
  dialogShowAllTracks: true,
  loadedVersion: null,
  serverVersion: null,
  libraryReady: false,
  libraryRefreshing: false,
  reloadingLibrary: false,
};

/** Live Cover Flow instance, or null when the grid is active. */
let coverflow: Coverflow | null = null;
/** IDs currently accepted by the live Cover Flow instance. */
let coverflowIds: string[] = [];
/** Live world map instance, or null before the map view is opened. */
let albumMap: AlbumMapHandle | null = null;
let albumMapLoading = false;
/** Fit the map to the pins after the next album reset. */
let mapNeedsFit = true;
/** True while an album page request is in flight. */
let albumsLoading = false;
/** Raw number of album rows consumed by pagination, including duplicates. */
let albumPageOffset = 0;
/** True after the server returns an empty page before its total is reached. */
let albumPagesExhausted = false;

const searchInput = $<HTMLInputElement>('#search');
const searchTrigger = $<HTMLInputElement>('#search-trigger');
const searchTriggerButton = $<HTMLButtonElement>('#search-trigger-button');
const searchActiveDot = $('#search-active-dot');
const searchDialog = $<HTMLDialogElement>('#search-dialog');
const searchForm = $<HTMLFormElement>('#search-form');
const searchDialogClose = $<HTMLButtonElement>('#search-dialog-close');
const searchOperatorFields = $('#search-operator-fields');
const searchHistoryHint = $('#search-history-hint');
const searchHistoryPrev = $<HTMLButtonElement>('#search-history-prev');
const searchHistoryNext = $<HTMLButtonElement>('#search-history-next');
const searchFieldWrap = $('.search-field');
const brand = $<HTMLAnchorElement>('.brand');
const siteHeader = $('.site-header');
const sortField = $('.sort-field');
const sortButton = $<HTMLButtonElement>('#sort-button');
const sortButtonText = $('#sort-button-text');
const sortPanel = $('#sort-panel');
const sortFieldOptions = $('#sort-field-options');
const sortOrderOptions = $('#sort-order-options');
const sortOrderGroup = $('#sort-order-group');
const modeAlbumsButton = $<HTMLButtonElement>('#mode-albums');
const modeTracksButton = $<HTMLButtonElement>('#mode-tracks');
const modeArtistsButton = $<HTMLButtonElement>('#mode-artists');
const modePlaylistsButton = $<HTMLButtonElement>('#mode-playlists');
const modePinsButton = $<HTMLButtonElement>('#mode-pins');
const statsEl = $('#library-stats');
const resultsHeader = $('.results-header');
const resultSummary = $('#result-summary');
const playAllButton = $<HTMLButtonElement>('#play-all');
const playAllLabel = $('#play-all-label');
const albumGrid = $('#album-grid');
const coverflowEl = $('#album-coverflow');
const coverflowCaption = $('#coverflow-caption');
const coverflowWrap = $('.album-coverflow-wrap');
const coverflowFullscreenButton = $<HTMLButtonElement>(
  '#coverflow-fullscreen',
);
const mapViewEl = $('#album-map-view');
const mapEl = $('#album-map');
const mapEmptyNote = $('#album-map-empty');
const mapUnplacedSection = $('#album-unplaced-section');
const mapUnplacedPanel = $('#album-unplaced-panel');
const mapUnplacedToggle = $<HTMLButtonElement>('#album-unplaced-toggle');
const mapUnplacedCount = $('#album-unplaced-count');
const mapUnplacedList = $<HTMLUListElement>('#album-unplaced-list');
const viewSwitch = $('#view-switch');
const shareSearchButton = $<HTMLButtonElement>('#share-search');
const trackList = $<HTMLUListElement>('#track-list');
const artistsView = $('#artists-view');
const playlistView = $('#playlist-view');
const pinsView = $('#pins-view');
const layoutEl = $('.layout');
const facetsPanel = $('.facets');
const emptyState = $('#empty-state');
const emptyTitle = $('#empty-title');
const emptyText = $('#empty-text');
const loadMoreButton = $<HTMLButtonElement>('#load-more');
const activeFilters = $('#active-filters');
const genreList = $('#genre-list');
const genreSearch = $<HTMLInputElement>('#genre-search');
const clearGenresButton = $<HTMLButtonElement>('#clear-genres');
const toggleAllButton = $<HTMLButtonElement>('#toggle-all-genres');
const regionList = $('#region-list');
const regionSearch = $<HTMLInputElement>('#region-search');
const clearRegionsButton = $<HTMLButtonElement>('#clear-regions');
const toggleAllRegionsButton = $<HTMLButtonElement>('#toggle-all-regions');
const serieList = $('#serie-list');
const serieSearch = $<HTMLInputElement>('#serie-search');
const clearSerieButton = $<HTMLButtonElement>('#clear-serie');
const toggleAllSeriesButton = $<HTMLButtonElement>('#toggle-all-series');
const genreModeInputs = document.querySelectorAll<HTMLInputElement>(
  'input[name="genre-mode"]',
);
const regionModeInputs = document.querySelectorAll<HTMLInputElement>(
  'input[name="region-mode"]',
);
const genreToggle = $<HTMLButtonElement>('#genre-toggle');
const genrePanel = $('#genre-panel');
const regionToggle = $<HTMLButtonElement>('#region-toggle');
const regionPanel = $('#region-panel');
const serieToggle = $<HTMLButtonElement>('#serie-toggle');
const seriePanel = $('#serie-panel');
const errorBanner = $('#error-banner');
const errorText = $('#error-text');
const errorAction = $<HTMLAnchorElement>('#error-action');
/** Which subsystem currently owns the header error banner. */
let errorSource: 'app' | 'player' | null = null;
const dialog = $<HTMLDialogElement>('#album-dialog');
const refreshButton = $<HTMLButtonElement>('#refresh-button');
const refreshDot = $('#refresh-dot');
const sessionButton = $<HTMLButtonElement>('#session-button');
const loginDialog = $<HTMLDialogElement>('#login-dialog');
const loginForm = $<HTMLFormElement>('#login-form');
const loginUsername = $<HTMLInputElement>('#login-username');
const loginPassword = $<HTMLInputElement>('#login-password');
const loginError = $('#login-error');
const loginSubmit = $<HTMLButtonElement>('#login-submit');
const loginCancel = $<HTMLButtonElement>('#login-cancel');
const searchHelpButton = $<HTMLButtonElement>('#search-help-button');
const searchHelpDialog = $<HTMLDialogElement>('#search-help-dialog');
const searchHelpClose = $<HTMLButtonElement>('#search-help-close');
const aboutContent = $<HTMLElement>('#about-content');
const aboutName = $('#about-name');
const aboutVersion = $('#about-version');
const aboutDescription = $('#about-description');
const aboutAuthor = $('#about-author');
const aboutContributors = $('#about-contributors');
const aboutIssues = $<HTMLAnchorElement>('#about-issues');
const aboutHomepage = $<HTMLAnchorElement>('#about-homepage');
const aboutError = $('#about-error');

const trackCache = new Map<string, TracksResponse>();
let requestSequence = 0;
let dialogSequence = 0;
/** True while a just-closed desktop trigger is restoring focus. */
let suppressSearchOpen = false;
/** Pointer-driven focus opens the dialog on click so the click can finish first. */
let searchTriggerPointerDown = false;
/** Element focused when the search dialog opened, for native focus restore. */
let searchDialogInvoker: HTMLElement | null = null;
/** Recent searches, newest first, loaded when the dialog opens. */
let searchHistory: string[] = [];
/** Navigation view built on the first Up; may omit a duplicate of the draft. */
let searchHistoryEntries: string[] = [];
/** Index into `searchHistoryEntries`; -1 means the draft is shown. */
let searchHistoryIndex = -1;
/** The draft restored by pressing Down past the newest history entry. */
let searchHistoryDraft = '';
let albumAbort: AbortController | null = null;
let trackAbort: AbortController | null = null;
let artistAbort: AbortController | null = null;
let playlistAbort: AbortController | null = null;
let pinAbort: AbortController | null = null;
let playerRestored = false;
let resultsLoading = false;
let playAllStarting = false;
let playAllToken = 0;
let retryTimer: number | undefined;
let statusPollTimer: number | undefined;
let statusProbeInFlight = false;
let statusRetryDelay = 0;
let suppressDialogCloseHistory = false;
let lastSyncedUrl = '';
/** True when the open playlist detail added the current history entry. */
let playlistHistoryPushed = false;
/** Album currently open in the dialog, mirrored into the URL path. */
let currentAlbum: AlbumSummary | null = null;
/** Album key from a direct /album/ URL, opened once the library is ready. */
let pendingAlbumKey: string | null = null;
let playlistsLoadedAt = 0;
let pinsLoadedAt = 0;
let liveRefreshTimer: number | undefined;
/**
 * Leave an already-playing stream alone after the session is lost. New
 * session-requiring actions still ask for sign-in; the player itself is only
 * signed out once playback stops or the stream fails.
 */
let deferPlayerSignOut = false;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function genreKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

function serieKey(name: string): string {
  return foldSearch(name).replace(/\s+/g, ' ').trim();
}

function selectedGenreKeys(): Set<string> {
  return new Set(state.selectedGenres.map(genreKey));
}

function selectedRegionKeys(): Set<string> {
  return new Set(state.selectedRegions.map(regionKey));
}

function selectedSeriesKeys(): Set<string> {
  return new Set(state.selectedSeries.map(serieKey));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function setSummary(text: string): void {
  resultSummary.textContent = text;
}

interface FacetDisclosure {
  toggle: HTMLButtonElement;
  panel: HTMLElement;
  section: HTMLElement;
}

function facetDisclosure(
  toggle: HTMLButtonElement,
  panel: HTMLElement,
): FacetDisclosure {
  const section = panel.closest<HTMLElement>('.facet-section');
  if (!section) throw new Error('Facet panel is missing its section');
  return { toggle, panel, section };
}

const facetDisclosures = [
  facetDisclosure(genreToggle, genrePanel),
  facetDisclosure(regionToggle, regionPanel),
  facetDisclosure(serieToggle, seriePanel),
];

function setFacetCollapsed(
  disclosure: FacetDisclosure,
  collapsed: boolean,
): void {
  disclosure.toggle.setAttribute('aria-expanded', String(!collapsed));
  disclosure.panel.hidden = collapsed;
  disclosure.section.classList.toggle('is-collapsed', collapsed);
}

function setAllFacetsCollapsed(collapsed: boolean): void {
  for (const disclosure of facetDisclosures) {
    setFacetCollapsed(disclosure, collapsed);
  }
}

function renderModeControls(): void {
  for (const input of genreModeInputs) {
    input.checked = input.value === state.genreMode;
  }
  for (const input of regionModeInputs) {
    input.checked = input.value === state.regionMode;
  }
}

/* ------------------------------------------------------------------ */
/* Sort menu                                                           */
/* ------------------------------------------------------------------ */

const SORT_FIELD_OPTIONS: ReadonlyArray<{ key: SortKey; label: string }> = [
  { key: 'added', label: 'Added on' },
  { key: 'released', label: 'Released on' },
  { key: 'artist', label: 'Artist name' },
  { key: 'album', label: 'Album name' },
  { key: 'random', label: 'Random' },
];

const SORT_ORDER_OPTIONS: ReadonlyArray<{ key: SortOrder; label: string }> = [
  { key: 'asc', label: 'Ascending (Oldest, A–Z)' },
  { key: 'desc', label: 'Descending (Newest, Z–A)' },
];

const sortFieldButtons = new Map<SortKey, HTMLButtonElement>();
const sortOrderButtons = new Map<SortOrder, HTMLButtonElement>();

function sortButtonLabel(): string {
  if (state.sort === 'random') return 'Random';
  const field =
    SORT_FIELD_OPTIONS.find((option) => option.key === state.sort)?.label ??
    'Added on';
  const order = state.order === 'asc' ? 'Ascending' : 'Descending';
  return `${field} · ${order}`;
}

function randomSeed(): number {
  return Math.floor(Math.random() * (MAX_RANDOM_SEED + 1));
}

function updateSortOptionButton(button: HTMLButtonElement, selected: boolean): void {
  button.setAttribute('aria-pressed', String(selected));
  const check = button.querySelector('.sort-check');
  if (check) check.textContent = selected ? '✓' : '';
}

function updateSortControl(): void {
  sortButtonText.textContent = sortButtonLabel();
  sortOrderGroup.hidden = state.sort === 'random';
  for (const [key, button] of sortFieldButtons) {
    updateSortOptionButton(button, key === state.sort);
  }
  for (const [key, button] of sortOrderButtons) {
    updateSortOptionButton(button, key === state.order);
  }
  updateSearchShareControl();
}

function closeSortPanel(): void {
  sortPanel.hidden = true;
  sortButton.setAttribute('aria-expanded', 'false');
}

function selectSort(sort: SortKey): void {
  closeSortPanel();
  if (sort === state.sort) {
    // Re-selecting Random reshuffles with a fresh seed.
    if (sort !== 'random') return;
    state.seed = randomSeed();
  } else {
    state.sort = sort;
    if (sort === 'random') state.seed = randomSeed();
  }
  updateSortControl();
  pushFilterState();
  void loadResults(true);
}

function selectOrder(order: SortOrder): void {
  closeSortPanel();
  if (order === state.order) return;
  state.order = order;
  updateSortControl();
  pushFilterState();
  void loadResults(true);
}

function buildSortOptions<K extends string>(
  options: ReadonlyArray<{ key: K; label: string }>,
  container: HTMLElement,
  buttons: Map<K, HTMLButtonElement>,
  selected: K,
  select: (key: K) => void,
): void {
  for (const option of options) {
    const button = el(
      'button',
      {
        type: 'button',
        class: 'sort-option',
        'data-key': option.key,
        'aria-pressed': String(option.key === selected),
      },
      el('span', { class: 'sort-check', 'aria-hidden': 'true', text: '✓' }),
      el('span', { class: 'sort-option-label', text: option.label }),
    );
    button.addEventListener('click', () => select(option.key));
    buttons.set(option.key, button);
    container.append(button);
  }
}

function buildSortMenu(): void {
  buildSortOptions(
    SORT_FIELD_OPTIONS,
    sortFieldOptions,
    sortFieldButtons,
    state.sort,
    selectSort,
  );
  buildSortOptions(
    SORT_ORDER_OPTIONS,
    sortOrderOptions,
    sortOrderButtons,
    state.order,
    selectOrder,
  );
  updateSortControl();

  sortButton.addEventListener('click', () => {
    sortPanel.hidden = !sortPanel.hidden;
    sortButton.setAttribute('aria-expanded', String(!sortPanel.hidden));
  });
  document.addEventListener('click', (event) => {
    if (sortPanel.hidden) return;
    if (!(event.target instanceof Node)) return;
    if (sortField.contains(event.target)) return;
    closeSortPanel();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !sortPanel.hidden) {
      closeSortPanel();
      sortButton.focus();
    }
  });
}

function isAlbumView(value: string | null): value is AlbumView {
  return value === 'grid' || value === 'coverflow' || value === 'map';
}

function loadAlbumView(): AlbumView {
  try {
    const stored = localStorage.getItem(ALBUM_VIEW_KEY);
    return isAlbumView(stored) ? stored : 'grid';
  } catch {
    return 'grid';
  }
}

function saveAlbumView(view: AlbumView): void {
  try {
    localStorage.setItem(ALBUM_VIEW_KEY, view);
  } catch {
    // localStorage may be unavailable; the current session still keeps it.
  }
}

function viewIcon(pathData: string): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('d', pathData);
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
}

/** Share-nodes icon used by every share control. */
function shareIcon(): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');

  for (const [cx, cy] of [
    ['18', '5'],
    ['6', '12'],
    ['18', '19'],
  ] as const) {
    const circle = document.createElementNS(namespace, 'circle');
    circle.setAttribute('cx', cx);
    circle.setAttribute('cy', cy);
    circle.setAttribute('r', '2.5');
    svg.append(circle);
  }

  const lines = document.createElementNS(namespace, 'path');
  lines.setAttribute('d', 'M8.2 10.9 15.8 6.1M8.2 13.1l7.6 4.8');
  svg.append(lines);
  return svg;
}

/** One icon button per available album view, driven by the mode registry. */
function renderViewSwitch(): void {
  viewSwitch.replaceChildren(
    ...ALBUM_VIEW_MODES.map((mode) => {
      const button = el(
        'button',
        {
          class: 'view-switch-option',
          type: 'button',
          title: mode.label,
          'aria-label': mode.label,
          'aria-pressed': String(state.albumView === mode.id),
          'data-view': mode.id,
        },
        viewIcon(mode.icon),
      );
      button.addEventListener('click', () => setAlbumView(mode.id));
      return button;
    }),
  );
  updateSearchShareControl();
}

function syncAlbumViewVisibility(): void {
  const albumsMode = state.searchMode === 'albums';
  const flow = albumsMode && state.albumView === 'coverflow';
  const mapView = albumsMode && state.albumView === 'map';
  viewSwitch.hidden = !albumsMode;
  albumGrid.hidden = !albumsMode || flow || mapView;
  coverflowEl.hidden = !flow;
  coverflowFullscreenButton.hidden = !flow;
  mapViewEl.hidden = !mapView;
  if (!mapView) mapUnplacedSection.hidden = true;
  if (mapView) {
    // The map branch of renderAlbums restores this when more pages exist.
    loadMoreButton.hidden = true;
    void ensureAlbumMap();
  }
  if (!flow) {
    exitCoverflowFullscreen();
    disposeCoverflow();
  }
  if (!mapView) albumMap?.hide();
}

async function ensureAlbumMap(): Promise<void> {
  if (state.searchMode !== 'albums' || state.albumView !== 'map') return;
  if (albumMap) {
    albumMap.invalidate();
    return;
  }
  if (albumMapLoading) return;

  albumMapLoading = true;
  try {
    const { createAlbumMap } = await import('./map.js');
    const handle = await createAlbumMap(mapEl, {
      onOpenAlbum: (album) => void openAlbum(album),
      onPlacement: renderMapDock,
      fullscreenTarget: mapViewEl,
    });
    if (state.searchMode !== 'albums' || state.albumView !== 'map') {
      handle.destroy();
      return;
    }
    albumMap = handle;
    const fit = mapNeedsFit;
    mapNeedsFit = false;
    handle.setAlbums(albumsForMap(), fit);
    handle.invalidate();
  } catch (error) {
    const retry = el('button', {
      class: 'button-secondary',
      type: 'button',
      text: 'Retry',
    });
    retry.addEventListener('click', () => {
      mapEl.replaceChildren();
      void ensureAlbumMap();
    });
    mapEl.replaceChildren(
      el(
        'div',
        { class: 'map-status map-status-error', role: 'alert' },
        el('p', { text: describe(error) }),
        retry,
      ),
    );
  } finally {
    albumMapLoading = false;
  }
}

/**
 * When a region filter is active, only pin each album in the selected
 * region(s) instead of every region it carries.
 */
function albumsForMap(): AlbumSummary[] {
  if (state.selectedRegions.length === 0) return state.albums;
  const selected = selectedRegionKeys();
  return state.albums.map((album) => ({
    ...album,
    regions: album.regions.filter((region) =>
      selected.has(regionKey(region)),
    ),
  }));
}

function renderUnplacedItem(
  album: AlbumSummary,
  unresolved: readonly string[],
): HTMLLIElement {
  const reason =
    unresolved.length > 0 ? `Unmapped: ${unresolved.join(', ')}` : '';
  const item = el(
    'button',
    {
      class: 'album-unplaced-item',
      type: 'button',
      title: reason || undefined,
      'aria-label': `Open ${album.album} by ${album.artist}${
        reason ? `. ${reason}` : ''
      }`,
    },
    createCover(album),
    el(
      'span',
      { class: 'album-unplaced-text' },
      el('span', { class: 'album-unplaced-album', text: album.album }),
      el('span', { class: 'album-unplaced-artist', text: album.artist }),
      ...(reason
        ? [el('span', { class: 'album-unplaced-reason', text: reason })]
        : []),
    ),
  );
  item.addEventListener('click', () => void openAlbum(album));
  return el('li', {}, item);
}

function renderMapDock(placement: AlbumMapPlacement): void {
  const count = placement.unplaced.length;
  mapUnplacedSection.hidden = count === 0;
  mapUnplacedCount.textContent = String(count);
  mapUnplacedList.replaceChildren(
    ...placement.unplaced.map((album) =>
      renderUnplacedItem(album, placement.unresolved.get(album.key) ?? []),
    ),
  );
  mapEmptyNote.hidden = !(
    state.albums.length > 0 && placement.placedCount === 0
  );
}

function setAlbumView(view: AlbumView): void {
  if (state.albumView === view) return;
  state.albumView = view;
  saveAlbumView(view);
  pushFilterState();
  renderViewSwitch();
  syncAlbumViewVisibility();
  if (state.searchMode !== 'albums') return;

  if (view === 'map') {
    renderAlbums();
    return;
  }

  if (albumsLoading && state.albums.length === 0) {
    if (view === 'coverflow') renderCoverflowStatus('Loading albums…');
    else renderSkeletons();
    return;
  }
  renderAlbums();
}

/** Reflect the Albums/Tracks/Playlists/Pins switch and mode-specific chrome. */
function renderSearchMode(): void {
  const tracks = state.searchMode === 'tracks';
  const artistsMode = state.searchMode === 'artists';
  const playlistsMode = state.searchMode === 'playlists';
  const pinsMode = state.searchMode === 'pins';
  const singleColumn = playlistsMode;
  modeAlbumsButton.setAttribute(
    'aria-pressed',
    String(!tracks && !artistsMode && !playlistsMode && !pinsMode),
  );
  modeTracksButton.setAttribute('aria-pressed', String(tracks));
  modeArtistsButton.setAttribute('aria-pressed', String(artistsMode));
  modePlaylistsButton.setAttribute('aria-pressed', String(playlistsMode));
  modePinsButton.hidden = !state.session.authenticated;
  modePinsButton.setAttribute('aria-pressed', String(pinsMode));
  trackList.hidden = !tracks;
  artistsView.hidden = !artistsMode;
  playlistView.hidden = !playlistsMode;
  pinsView.hidden = !pinsMode;
  layoutEl.classList.toggle('is-playlists', playlistsMode);
  layoutEl.classList.toggle('is-artists', artistsMode);
  facetsPanel.hidden = singleColumn;
  searchFieldWrap.hidden = singleColumn;
  sortField.hidden = singleColumn || artistsMode || pinsMode;
  resultsHeader.hidden =
    state.searchMode === 'playlists' && state.selectedPlaylistId !== null;
  if (singleColumn) activeFilters.hidden = true;
  else resultSummary.hidden = false;
  emptyTitle.textContent = pinsMode
    ? 'No pins found'
    : playlistsMode
      ? 'No playlists found'
      : artistsMode
        ? 'No artists found'
        : tracks
          ? 'No tracks found'
          : 'No albums found';
  emptyText.textContent = pinsMode
    ? 'Pin albums, artists, or genres in Synology AudioStation to see them here.'
    : playlistsMode
      ? 'Sign in to see your personal playlists, or configure a DSM service account for shared playlists.'
      : 'Try a different search or clear the filters.';
  loadMoreButton.textContent = pinsMode
    ? 'Load more pins'
    : playlistsMode
      ? 'Load more tracks'
      : artistsMode
        ? 'Load more artists'
        : tracks
          ? 'Load more tracks'
          : 'Load more albums';
  searchInput.placeholder = tracks
    ? 'Search tracks…'
    : 'Search the mediatheque…';
  searchTrigger.placeholder = searchInput.placeholder;
  renderSearchTrigger();
  syncAlbumViewVisibility();
  updateSearchShareControl();
}

/** Reflect the applied query in the header trigger and the mobile icon. */
function renderSearchTrigger(): void {
  const tracks = state.searchMode === 'tracks';
  const base = tracks ? 'Search tracks' : 'Search the mediatheque';
  const hasQuery = state.q.length > 0;
  const label = hasQuery ? `${base} (current query: ${state.q})` : base;

  searchTrigger.value = state.q;
  searchTrigger.setAttribute('aria-label', label);
  searchTriggerButton.setAttribute('aria-label', label);
  searchTriggerButton.classList.toggle('has-query', hasQuery);
  searchActiveDot.hidden = !hasQuery;
}

/** Render the compact operator legend from the parser's shared field list. */
function renderSearchOperatorSummary(): void {
  searchOperatorFields.replaceChildren(
    ...SEARCH_FIELDS.map((field) => {
      const button = el('button', {
        class: 'search-operator-field',
        type: 'button',
        title: `Insert ${field}:`,
        'aria-label': `Insert ${field}: in the search`,
        text: `${field}:`,
      });
      button.addEventListener('click', () => insertSearchField(field));
      return button;
    }),
  );
}

/**
 * Apply a pure insertion helper to the search draft at the current
 * selection or caret, then restore focus and the resulting selection.
 */
function applySearchDraftEdit(
  edit: (
    draft: string,
    selectionStart: number,
    selectionEnd: number,
  ) => SearchFieldInsertion,
): void {
  const draft = searchInput.value;
  const selectionStart = searchInput.selectionStart ?? draft.length;
  const selectionEnd = searchInput.selectionEnd ?? selectionStart;
  const insertion = edit(draft, selectionStart, selectionEnd);
  searchInput.value = insertion.value;
  searchInput.focus();
  searchInput.setSelectionRange(
    insertion.selectionStart,
    insertion.selectionEnd,
  );
}

/**
 * Apply a field prefix to the search draft at the current selection/caret.
 * The pure insertion rules live in searchFieldInsert.ts.
 */
function insertSearchField(field: SearchField): void {
  applySearchDraftEdit((draft, selectionStart, selectionEnd) =>
    insertFieldIntoQuery(draft, selectionStart, selectionEnd, field),
  );
}

function bindSearchOperatorButtons(): void {
  const operators: readonly SearchOperator[] = [
    'and',
    'or',
    'not',
    'quote',
    'parens',
  ];
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '[data-operator]',
  )) {
    const operator = button.dataset.operator as SearchOperator | undefined;
    if (!operator || !operators.includes(operator)) continue;
    button.addEventListener('click', () => {
      applySearchDraftEdit((draft, selectionStart, selectionEnd) =>
        insertSearchOperator(draft, selectionStart, selectionEnd, operator),
      );
    });
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '[data-whole-word]',
  )) {
    const alwaysQuote = button.dataset.wholeWord === 'quoted';
    button.addEventListener('click', () => {
      applySearchDraftEdit((draft, selectionStart, selectionEnd) =>
        insertWholeWord(draft, selectionStart, selectionEnd, alwaysQuote),
      );
    });
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '[data-whole-field]',
  )) {
    const alwaysQuote = button.dataset.wholeField === 'quoted';
    button.addEventListener('click', () => {
      applySearchDraftEdit((draft, selectionStart, selectionEnd) =>
        insertWholeWord(
          draft,
          selectionStart,
          selectionEnd,
          alwaysQuote,
          '==',
        ),
      );
    });
  }
}

function setSearchMode(mode: SearchMode): void {
  if (state.searchMode === mode) return;
  if (mode === 'pins' && !state.session.authenticated) return;

  state.searchMode = mode;
  state.fallback = null;
  albumAbort?.abort();
  trackAbort?.abort();
  artistAbort?.abort();
  playlistAbort?.abort();
  pinAbort?.abort();
  playlistHistoryPushed = false;
  if (mode === 'playlists') {
    state.selectedPlaylist = null;
    state.selectedPlaylistId = null;
    state.playlistTracks = [];
    state.playlistTotal = 0;
  }
  if (mode === 'pins') {
    state.pins = [];
    state.pinTotal = 0;
  }
  if (mode === 'artists') state.artists = [];
  renderSearchMode();
  renderFacets();
  renderRegions();
  renderSeries();
  pushFilterState();
  window.scrollTo({ top: 0 });
  void loadResults(true);
}

/** Load one page for the active mode. */
function loadResults(reset: boolean): Promise<number | null> {
  if (state.searchMode === 'pins') return loadPins();
  if (state.searchMode === 'playlists') {
    return state.selectedPlaylistId
      ? loadPlaylistTracks(reset)
      : loadPlaylists();
  }
  if (state.searchMode === 'artists') return loadArtists(reset);
  return state.searchMode === 'tracks'
    ? loadTrackResults(reset)
    : loadAlbums(reset);
}

function renderResults(): void {
  if (state.searchMode === 'pins') {
    renderPins();
    return;
  }
  if (state.searchMode === 'playlists') {
    if (state.selectedPlaylistId) renderPlaylistDetail();
    else renderPlaylists();
    return;
  }
  if (state.searchMode === 'artists') {
    renderArtists();
    return;
  }
  if (state.searchMode === 'tracks') renderTrackResults();
  else renderAlbums();
}

function renderCurrentSkeletons(count = SKELETON_COUNT): void {
  if (state.searchMode === 'pins') {
    renderPinSkeletons(count);
    return;
  }
  if (state.searchMode === 'playlists') {
    renderPlaylistSkeletons(count);
    return;
  }
  if (state.searchMode === 'artists') {
    renderArtistSkeletons(count);
    return;
  }
  if (state.searchMode === 'tracks') renderTrackSkeletons(count);
  else renderAlbumSkeletons(count);
}

/** The facet controls mirror a query made only of facet terms. */
function syncSelectionsFromQuery(): void {
  const parsed = parseFacetSelectionFromQuery(state.q);
  state.selectedGenres = parsed.genres;
  state.genreMode = parsed.genreMode;
  state.selectedRegions = parsed.regions;
  state.regionMode = parsed.regionMode;
  state.selectedSeries = parsed.series;
  renderModeControls();
}

/** Facet controls rebuild the top query from the selected terms. */
function applyFacetSelection(): void {
  const selection = {
    genres: state.selectedGenres,
    genreMode: state.genreMode,
    regions: state.selectedRegions,
    regionMode: state.regionMode,
    series: state.selectedSeries,
  };
  // Keep every non-facet clause; replace only the generated facet clauses.
  const nonFacetClauses = splitTopLevelAnd(state.q).filter(
    (clause) => parseFacetQuery(clause) === null,
  );
  let query: string;
  if (nonFacetClauses.length === 0) {
    query = buildFacetQuery(selection);
  } else {
    const facetClauses = buildFacetGroups(selection).map((group) =>
      /\s(?:OR|AND)\s/i.test(group) ? `(${group})` : group,
    );
    query = [...nonFacetClauses, ...facetClauses].join(' AND ');
  }
  if (state.q === query) return;

  state.q = query;
  searchInput.value = query;
  pushFilterState();
  renderFacets();
  renderRegions();
  renderSeries();
  renderModeControls();
  renderActiveFilters();
  renderSearchTrigger();
  void loadResults(true);
}

/** Apply a top-level clause edit and re-derive the facet controls. */
function applyQueryClauses(clauses: readonly string[]): void {
  const query = clauses.join(' AND ').trim();
  if (query === state.q) return;
  state.q = query;
  searchInput.value = query;
  syncSelectionsFromQuery();
  pushFilterState();
  renderFacets();
  renderRegions();
  renderSeries();
  renderActiveFilters();
  renderSearchTrigger();
  void loadResults(true);
}

interface ErrorAction {
  href: string;
  label: string;
}

function setErrorAction(action: ErrorAction | null): void {
  if (!action) {
    errorAction.hidden = true;
    errorAction.removeAttribute('href');
    errorAction.textContent = '';
    return;
  }
  errorAction.href = action.href;
  errorAction.textContent = action.label;
  errorAction.hidden = false;
}

function showError(message: string, action: ErrorAction | null = null): void {
  errorSource = 'app';
  errorText.textContent = message;
  setErrorAction(action);
  errorBanner.hidden = false;
}

function showPlayerError(error: {
  message: string;
  fallbackHref: string | null;
}): void {
  errorSource = 'player';
  errorText.textContent = error.message;
  setErrorAction(
    error.fallbackHref
      ? { href: error.fallbackHref, label: 'Open in Audio Station' }
      : null,
  );
  errorBanner.hidden = false;
}

function hideError(): void {
  errorSource = null;
  errorBanner.hidden = true;
  setErrorAction(null);
}

function externalLink(text: string, href: string): HTMLAnchorElement {
  return el('a', {
    href,
    target: '_blank',
    rel: 'noopener noreferrer',
    text,
  });
}

function aboutPersonNode(
  person: NonNullable<AboutResponse['author']>,
): Node {
  return person.url
    ? externalLink(person.name, person.url)
    : document.createTextNode(person.name);
}

function renderAbout(info: AboutResponse): void {
  aboutContent.hidden = false;
  aboutError.hidden = true;
  aboutName.textContent = info.name;
  aboutVersion.textContent = `${info.version} · schema ${info.schemaVersion}`;
  aboutDescription.textContent = info.description;

  aboutAuthor.replaceChildren(
    info.author
      ? aboutPersonNode(info.author)
      : document.createTextNode('—'),
  );

  if (info.contributors.length === 0) {
    aboutContributors.textContent = '—';
  } else {
    const nodes: Node[] = [];
    for (const [index, contributor] of info.contributors.entries()) {
      if (index > 0) nodes.push(document.createTextNode(', '));
      nodes.push(aboutPersonNode(contributor));
    }
    aboutContributors.replaceChildren(...nodes);
  }

  if (info.issuesUrl) {
    aboutIssues.href = info.issuesUrl;
    aboutIssues.hidden = false;
  } else {
    aboutIssues.removeAttribute('href');
    aboutIssues.hidden = true;
  }

  if (info.homepageUrl) {
    aboutHomepage.href = info.homepageUrl;
    aboutHomepage.hidden = false;
  } else {
    aboutHomepage.removeAttribute('href');
    aboutHomepage.hidden = true;
  }
}

async function loadAbout(): Promise<void> {
  try {
    renderAbout(await api.about());
  } catch {
    aboutContent.hidden = true;
    aboutError.hidden = false;
  }
}

/* ------------------------------------------------------------------ */
/* Library refresh                                                     */
/* ------------------------------------------------------------------ */

function updateRefreshControl(): void {
  const hasVersions =
    state.libraryReady &&
    state.loadedVersion !== null &&
    state.serverVersion !== null;
  const stale =
    hasVersions && state.loadedVersion !== state.serverVersion;
  const serverBusy = state.libraryRefreshing;
  const clientBusy = state.reloadingLibrary;

  refreshButton.disabled = !stale || serverBusy || clientBusy;
  refreshButton.classList.toggle(
    'is-stale',
    stale && !serverBusy && !clientBusy,
  );
  refreshButton.classList.toggle('is-updating', serverBusy || clientBusy);
  refreshDot.hidden = !(stale && !serverBusy && !clientBusy);

  refreshButton.title = !state.libraryReady
    ? 'Library is loading…'
    : clientBusy
      ? 'Reloading library…'
      : serverBusy
        ? 'Library is being updated…'
        : stale
          ? 'Library updated — click to reload'
          : 'Library is up to date';
  refreshButton.setAttribute(
    'aria-label',
    stale && !serverBusy && !clientBusy
      ? 'Reload library snapshot'
      : refreshButton.title,
  );
}

function scheduleStatusPoll(delay: number): void {
  if (statusPollTimer !== undefined) window.clearTimeout(statusPollTimer);
  statusPollTimer = window.setTimeout(() => {
    statusPollTimer = undefined;
    void pollStatus();
  }, delay);
}

async function pollStatus(): Promise<void> {
  if (document.hidden) {
    scheduleStatusPoll(STATUS_POLL_MS);
    return;
  }
  if (statusProbeInFlight) return;
  if (statusPollTimer !== undefined) {
    window.clearTimeout(statusPollTimer);
    statusPollTimer = undefined;
  }
  statusProbeInFlight = true;
  const sessionAtRequest = state.session;
  let failed = false;
  try {
    const status = await api.status();
    const previousVersion = state.serverVersion;
    state.libraryReady = status.ready;
    state.serverVersion = status.libraryVersion;
    state.libraryRefreshing = status.refreshing;
    state.playbackEnabled = status.playbackEnabled === true;
    state.audioStationLinkEnabled = status.audioStationLinkEnabled === true;
    state.screenWakeLockEnabled = status.screenWakeLockEnabled === true;
    state.pageSize = status.pageSize;
    state.searchHistoryLimit = status.searchHistoryLimit;
    // A status request that overlapped a sign-in/out carries stale auth state.
    if (state.session === sessionAtRequest) {
      applyServerSession(
        status.authenticated === true,
        status.account ?? null,
      );
    }
    syncPlayerConfig();
    player.retryIfStalled();
    player.resumeAfterServerReconnect();
    if (status.ready) renderStats(status);
    updateRefreshControl();

    // Album pins resolve against the index, so re-read them when it changes.
    if (
      previousVersion !== null &&
      previousVersion !== status.libraryVersion &&
      state.searchMode === 'pins' &&
      state.session.authenticated &&
      !pinAbort &&
      !resultsLoading &&
      !document.querySelector('dialog[open]')
    ) {
      void loadPins({ quiet: true });
    }
  } catch {
    failed = true;
  } finally {
    statusProbeInFlight = false;
    if (failed) {
      statusRetryDelay =
        statusRetryDelay === 0
          ? STATUS_RETRY_MIN_MS
          : Math.min(statusRetryDelay * 2, STATUS_POLL_MS);
      scheduleStatusPoll(statusRetryDelay);
    } else {
      statusRetryDelay = 0;
      scheduleStatusPoll(STATUS_POLL_MS);
    }
  }
}

function startStatusPolling(): void {
  statusRetryDelay = 0;
  scheduleStatusPoll(STATUS_POLL_MS);
}

/** Whether the active live view is due for a quiet background refresh. */
function liveModeRefreshDue(): boolean {
  if (document.hidden || document.querySelector('dialog[open]')) return false;
  if (resultsLoading) return false;
  const now = Date.now();
  if (state.searchMode === 'playlists') {
    return (
      state.selectedPlaylistId === null &&
      playlistAbort === null &&
      now - playlistsLoadedAt >= LIVE_REFRESH_MS
    );
  }
  if (state.searchMode === 'pins') {
    return (
      state.session.authenticated &&
      pinAbort === null &&
      now - pinsLoadedAt >= LIVE_REFRESH_MS
    );
  }
  return false;
}

function refreshLiveModeIfDue(): void {
  if (!liveModeRefreshDue()) return;
  if (state.searchMode === 'playlists') {
    void loadPlaylists({ quiet: true, refresh: true });
  } else if (state.searchMode === 'pins') {
    void loadPins({ quiet: true, refresh: true });
  }
}

function startLiveModeRefresh(): void {
  if (liveRefreshTimer !== undefined) {
    window.clearInterval(liveRefreshTimer);
  }
  liveRefreshTimer = window.setInterval(
    refreshLiveModeIfDue,
    LIVE_REFRESH_CHECK_MS,
  );
}

async function reloadLibrary(): Promise<void> {
  if (state.reloadingLibrary) return;

  const mode = state.searchMode;
  const playlistId = mode === 'playlists' ? state.selectedPlaylistId : null;
  const scrollY = window.scrollY;
  const pageSize = Math.max(1, state.pageSize);

  state.reloadingLibrary = true;
  state.fallback = null;
  albumAbort?.abort();
  trackAbort?.abort();
  artistAbort?.abort();
  playlistAbort?.abort();
  pinAbort?.abort();

  const controller = new AbortController();
  if (mode === 'tracks') trackAbort = controller;
  else if (mode === 'artists') artistAbort = controller;
  else if (mode === 'playlists') playlistAbort = controller;
  else if (mode === 'pins') pinAbort = controller;
  else albumAbort = controller;

  requestSequence += 1;
  loadMoreButton.disabled = true;
  updateRefreshControl();

  try {
    const facets = await api.genres();
    if (controller.signal.aborted) return;

    let dataVersion: number | null = null;
    let fallback: SearchFallback | null = null;

    if (mode === 'tracks') {
      const loaded = await loadPages<TrackSummary>(
        async (offset, limit) => {
          const response = await api.searchTracks(
            {
              q: state.q,
              sort: state.sort,
              order: state.order,
              seed: state.seed,
              offset,
              limit,
            },
            controller.signal,
          );
          fallback = response.fallback ?? null;
          return {
            items: response.tracks,
            total: response.total,
            version: response.libraryVersion,
          };
        },
        { pageSize, target: state.tracks.length, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      state.tracks = loaded.items;
      state.trackTotal = loaded.total;
      dataVersion = loaded.version;
    } else if (mode === 'artists') {
      const loaded = await loadPages<ArtistFacet>(
        async (offset, limit) => {
          const response = await api.artists(
            { q: state.q, offset, limit },
            controller.signal,
          );
          fallback = response.fallback ?? null;
          return {
            items: response.artists,
            total: response.total,
            version: response.libraryVersion,
          };
        },
        { pageSize, target: state.artists.length, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      state.artists = loaded.items;
      state.artistTotal = loaded.total;
      dataVersion = loaded.version;
    } else if (mode === 'playlists' && playlistId !== null) {
      let playlist: PlaylistSummary | null = null;
      const loaded = await loadPages<PlaylistTrack>(
        async (offset, limit) => {
          const response = await api.playlistTracks(
            playlistId,
            offset,
            limit,
            controller.signal,
            true,
          );
          playlist = response.playlist;
          return { items: response.tracks, total: response.total };
        },
        {
          pageSize,
          target: state.playlistTracks.length,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      state.selectedPlaylist = playlist ?? state.selectedPlaylist;
      state.playlistTracks = loaded.items;
      state.playlistTotal = loaded.total;
    } else if (mode === 'playlists') {
      const response = await api.playlists(true);
      if (controller.signal.aborted) return;
      state.playlists = [...response.personal, ...response.shared];
      state.pinnedPlaylists = response.pinned ?? [];
      playlistsLoadedAt = Date.now();
    } else if (mode === 'pins') {
      const response = await api.pins(true, state.q);
      if (controller.signal.aborted) return;
      fallback = response.fallback ?? null;
      state.pins = response.pins;
      state.pinTotal = response.allTotal ?? response.pins.length;
      pinsLoadedAt = Date.now();
    } else {
      let albumRawLoaded = 0;
      const loaded = await loadPages<AlbumSummary>(
        async (offset, limit) => {
          const response = await api.albums(
            {
              q: state.q,
              sort: state.sort,
              order: state.order,
              seed: state.seed,
              offset,
              limit,
            },
            controller.signal,
          );
          albumRawLoaded = offset + response.albums.length;
          fallback = response.fallback ?? null;
          return {
            items: response.albums,
            total: response.total,
            version: response.libraryVersion,
          };
        },
        { pageSize, target: state.albums.length, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      state.albums = uniqueAlbums(loaded.items);
      state.total = loaded.total;
      albumPageOffset = albumRawLoaded;
      albumPagesExhausted = loaded.items.length === 0;
      dataVersion = loaded.version;
    }

    if (
      controller.signal.aborted ||
      state.searchMode !== mode ||
      (mode === 'playlists' && state.selectedPlaylistId !== playlistId)
    ) {
      return;
    }
    const version = dataVersion ?? facets.libraryVersion;
    state.facets = facets.genres;
    state.facetByKey = new Map(
      facets.genres.map((genre) => [genre.key, genre]),
    );
    state.regionFacets = facets.regions;
    state.regionByKey = new Map(
      facets.regions.map((region) => [region.key, region]),
    );
    state.seriesFacets = facets.series;
    state.totalAlbums = facets.totalAlbums;
    state.loadedVersion = Math.min(facets.libraryVersion, version);
    state.libraryReady = true;
    state.fallback = fallback;
    const newestVersion = Math.max(facets.libraryVersion, version);
    if (
      state.serverVersion === null ||
      newestVersion > state.serverVersion
    ) {
      state.serverVersion = newestVersion;
    }

    closeDialogForReload();
    trackCache.clear();
    hideError();
    renderFacets();
    renderRegions();
    renderSeries();
    renderResults();
    renderSearchMode();
    albumGrid.removeAttribute('aria-busy');
    trackList.removeAttribute('aria-busy');
    window.scrollTo({ top: scrollY });
    void pollStatus();
  } catch (error) {
    if (controller.signal.aborted) return;
    showError(describe(error));
  } finally {
    if (albumAbort === controller) albumAbort = null;
    if (trackAbort === controller) trackAbort = null;
    if (artistAbort === controller) artistAbort = null;
    if (playlistAbort === controller) playlistAbort = null;
    if (pinAbort === controller) pinAbort = null;
    state.reloadingLibrary = false;
    loadMoreButton.disabled = false;
    albumGrid.removeAttribute('aria-busy');
    trackList.removeAttribute('aria-busy');
    updateRefreshControl();
  }
}

/* ------------------------------------------------------------------ */
/* Synology session                                                    */
/* ------------------------------------------------------------------ */

function renderSession(): void {
  modePinsButton.hidden = !state.session.authenticated;
  if (!state.playbackEnabled) {
    sessionButton.hidden = true;
    return;
  }

  sessionButton.hidden = false;
  if (state.session.authenticated) {
    const account = state.session.account ?? 'Signed in';
    sessionButton.textContent = account;
    sessionButton.title = `Signed in as ${account}. Click to sign out.`;
    sessionButton.setAttribute(
      'aria-label',
      `Signed in as ${account}. Sign out.`,
    );
    sessionButton.classList.add('is-authenticated');
  } else {
    sessionButton.textContent = 'Sign in';
    sessionButton.title = 'Sign in to Synology to play albums';
    sessionButton.setAttribute('aria-label', 'Sign in to Synology');
    sessionButton.classList.remove('is-authenticated');
  }
  updatePlayAllButton();
}

/** Drop personal data and views without touching playback state. */
function clearUserSessionUi(): void {
  cancelPendingPlayAll();
  state.pendingPlayAction = null;
  state.pendingPlayerResume = false;
  state.playlists = [];
  state.selectedPlaylist = null;
  state.selectedPlaylistId = null;
  state.playlistTracks = [];
  state.playlistTotal = 0;
  state.pinnedPlaylists = [];
  state.pins = [];
  state.pinTotal = 0;
  playlistHistoryPushed = false;

  const wasPins = state.searchMode === 'pins';
  renderSession();
  if (wasPins) {
    state.searchMode = 'albums';
    // Keep a direct album URL intact until its dialog has opened.
    if (!isAlbumPath(location.pathname)) syncUrl();
    lastSyncedUrl = currentUrl();
    renderSearchMode();
    void loadResults(true);
  } else if (state.searchMode === 'playlists') {
    pushFilterState();
    renderPlaylistSkeletons();
    void loadPlaylists();
  } else {
    refreshAlbumCards();
  }
  hideError();
}

interface SessionLossOptions {
  /** Open the sign-in dialog now. Status detection stays silent. */
  dialog: boolean;
  /** Leave an already-playing stream running. */
  keepPlaying: boolean;
  /** Resume the current item after sign-in. */
  resume: boolean;
}

function handleSessionLost(options: SessionLossOptions): void {
  const wasSignedIn = state.session.authenticated;
  state.session = { authenticated: false, account: null };
  const stalled = options.keepPlaying && player.isStalled();
  deferPlayerSignOut =
    options.keepPlaying && player.hasActivePlayback() && !stalled;

  // A repeated 401 while the user is already signing in must not wipe a
  // pending play action or reset the login form.
  if (wasSignedIn) clearUserSessionUi();
  if (
    (options.resume ||
      player.hasPendingResumeAfterReconnect() ||
      stalled) &&
    !deferPlayerSignOut
  ) {
    state.pendingPlayerResume = true;
  }
  syncPlayerConfig();

  if (options.dialog && !loginDialog.open) {
    openLoginDialog('Your session expired. Sign in again.');
  }
}

function applyServerSession(
  authenticated: boolean,
  account: string | null,
): void {
  if (authenticated) {
    if (!state.session.authenticated || state.session.account !== account) {
      state.session = { authenticated: true, account };
      deferPlayerSignOut = false;
      syncPlayerConfig();
      renderSession();
    }
    return;
  }
  if (state.session.authenticated) {
    handleSessionLost({
      dialog: false,
      keepPlaying: player.hasActivePlayback(),
      resume: false,
    });
  }
}

async function loadSession(): Promise<void> {
  try {
    state.session = await api.session();
  } catch {
    state.session = { authenticated: false, account: null };
  }
  if (!state.session.authenticated && state.searchMode === 'pins') {
    state.searchMode = 'albums';
    state.pins = [];
    state.pinTotal = 0;
    // Keep a direct album URL intact until its dialog has opened.
    if (!isAlbumPath(location.pathname)) syncUrl();
    lastSyncedUrl = currentUrl();
    renderSearchMode();
  }
  syncPlayerConfig();
  renderSession();
  refreshAlbumCards();
}

function refreshAlbumCards(forcePlaylists = false): void {
  if (state.searchMode === 'pins') {
    if (state.session.authenticated) void loadPins();
    return;
  }
  if (state.searchMode === 'playlists') {
    if (
      forcePlaylists ||
      state.playlists.length > 0 ||
      state.selectedPlaylistId
    ) {
      void loadPlaylists();
    }
    return;
  }
  if (state.searchMode === 'tracks') {
    if (state.tracks.length > 0) renderTrackResults();
  } else if (state.albums.length > 0) {
    renderAlbums();
  }
}

/* ------------------------------------------------------------------ */
/* Native playback                                                     */
/* ------------------------------------------------------------------ */

interface AlbumPlaybackContext {
  albumKey: string;
  album: string;
  artist: string;
  tracks: Track[];
}

interface AlbumTrackContext extends AlbumPlaybackContext {
  albumGenres: string[];
  albumRegions: string[];
  commonGenres: Set<string>;
  commonRegions: Set<string>;
  /** Track order Play all uses for the current filter state. */
  playbackTracks: Track[];
  /** Active track-filter query used by Play all, or null for all tracks. */
  playbackQuery: string | null;
}

const fetchQueuePage: QueuePageFetcher = async (
  descriptor,
  offset,
  limit,
  signal,
) => {
  if (descriptor.playlistId) {
    const response = await api.playlistTracks(
      descriptor.playlistId,
      offset,
      limit,
      signal,
    );
    return {
      tracks: response.tracks
        .map((track) => playlistPlayerTrack(track))
        .filter((track): track is PlayerTrack => track !== null),
      total: response.total,
      libraryVersion: state.serverVersion ?? 0,
      sourceCount: response.tracks.length,
    };
  }
  if (descriptor.albumKey) {
    const albumKey = descriptor.albumKey;
    const response = await loadAlbumTracks(albumKey, descriptor.q);
    const allTracks = descriptor.q
      ? response.tracks.filter((track) => track.matches)
      : response.tracks;
    const page = allTracks.slice(offset, offset + limit);
    return {
      tracks: page.map((track) =>
        playerTrackFromTrack(
          track,
          albumKey,
          response.album,
          response.artist,
        ),
      ),
      total: allTracks.length,
      libraryVersion: state.serverVersion ?? 0,
    };
  }
  const response = await api.playbackTracks(
    { ...descriptor, offset, limit },
    signal,
  );
  return {
    tracks: response.tracks.map(playerTrackFromSummary),
    total: response.total,
    libraryVersion: response.libraryVersion,
  };
};

function syncPlayerConfig(): void {
  const keepPlaying =
    deferPlayerSignOut && player.hasActivePlayback();
  if (deferPlayerSignOut && !keepPlaying) deferPlayerSignOut = false;
  player.configure({
    nativeEnabled: state.playbackEnabled,
    audioStationLinkEnabled: state.audioStationLinkEnabled,
    screenWakeLockEnabled: state.screenWakeLockEnabled,
    signedIn: state.session.authenticated || keepPlaying,
    queueWindowSize: state.pageSize,
    queueRefillThreshold: QUEUE_REFILL_THRESHOLD,
    fetchQueuePage,
    onQueueCleared: cancelPendingPlayAll,
    ensureAuthenticated: ensurePlayerAuthenticated,
    checkSession: checkPlayerSession,
    onSessionExpired: () => {
      handleSessionLost({
        dialog: true,
        keepPlaying: false,
        resume: true,
      });
    },
    onError: (error) => {
      if (error) {
        showPlayerError(error);
        if (player.hasPendingResumeAfterReconnect()) void pollStatus();
      } else if (errorSource === 'player') {
        hideError();
      }
    },
    onQueueNotice: (notice) => showToast(queueNoticeMessage(notice)),
    onArtistClick: (name) => navigateToSearch(artistTermFor(name)),
    onAlbumClick: (albumKey) => {
      void openAlbumDialogByKey(albumKey);
    },
  });
  if (!playerRestored && state.playbackEnabled) {
    playerRestored = true;
    player.restore();
  }
  syncCoverflowWakeLock();
}

function queueNoticeMessage(notice: QueueNotice): string {
  return notice.label ? `Playing ${notice.label}` : 'Play queue replaced';
}

async function checkPlayerSession(): Promise<boolean | null> {
  try {
    return (await api.session()).authenticated;
  } catch {
    return null;
  }
}

function ensurePlayerAuthenticated(): boolean {
  if (state.session.authenticated) return true;
  state.pendingPlayerResume = true;
  openLoginDialog();
  return false;
}

function playbackActionsAvailable(): boolean {
  return state.playbackEnabled;
}

function playLinkTitle(what: string): string {
  if (state.audioStationLinkEnabled) {
    return `Play ${what} (Ctrl/Cmd-click for Audio Station)`;
  }
  return `Play ${what}`;
}

function playLinkLabel(): string {
  return 'Play';
}

/** Track Play starts the surrounding queue from the clicked track. */
function trackPlayTitle(title: string): string {
  if (state.audioStationLinkEnabled) {
    return `Play ${title} (Ctrl/Cmd-click for Audio Station)`;
  }
  return `Play ${title}`;
}

function playerTrackFromTrack(
  track: Track,
  albumKey: string,
  album: string,
  artist: string,
): PlayerTrack {
  return {
    musicId: track.id,
    title: track.title,
    artist: track.artist?.trim() || track.albumArtist?.trim() || artist,
    artists: track.artists,
    album,
    albumKey,
    duration: track.duration,
    playable: track.playable,
  };
}

function playerTrackFromSummary(track: TrackSummary): PlayerTrack {
  return {
    musicId: track.id,
    title: track.title,
    artist: track.artist?.trim() || track.albumArtist,
    artists: track.artists,
    album: track.album,
    albumKey: track.albumKey,
    duration: track.duration,
    playable: track.playable,
  };
}

/** Playlist tracks without an indexed `music.id` cannot stream natively. */
function playlistPlayerTrack(track: PlaylistTrack): PlayerTrack | null {
  if (track.musicId === null) return null;
  return {
    musicId: track.musicId,
    title: track.title,
    artist: track.artist,
    artists: track.artists,
    album: track.album,
    albumKey: track.albumKey,
    duration: track.duration,
    playable: track.playable,
  };
}

function cancelPendingPlayAll(): number {
  playAllToken += 1;
  playAllStarting = false;
  updatePlayAllButton();
  return playAllToken;
}

/** First source offset of the page containing `index`. */
function pageStartForIndex(index: number): number {
  const pageSize = Math.max(1, Math.floor(state.pageSize));
  return Math.floor(Math.max(0, index) / pageSize) * pageSize;
}

function playlistQueueDescriptor(playlistId: string): QueueSourceDescriptor {
  return {
    mode: 'tracks',
    q: '',
    sort: 'added',
    order: 'desc',
    seed: 0,
    playlistId,
  };
}

function albumQueueDescriptor(
  albumKey: string,
  query: string | null,
): QueueSourceDescriptor {
  return {
    mode: 'tracks',
    q: query ?? '',
    sort: 'added',
    order: 'desc',
    seed: 0,
    albumKey,
  };
}

interface StartPagedQueueOptions {
  descriptor: QueueSourceDescriptor;
  /** Source offset of the page containing the selected track. */
  pageOffset: number;
  /** Index within that page when `trackId` is not supplied. */
  startIndex: number;
  label: string;
  emptyMessage: string;
  /** Music id of the clicked track, located in the fetched page. */
  trackId?: number;
}

/** Start a lazily refilled queue from one source page. */
async function startPagedQueue(
  options: StartPagedQueueOptions,
): Promise<void> {
  if (!state.playbackEnabled) return;
  const limit = Math.max(1, Math.floor(state.pageSize));
  const token = cancelPendingPlayAll();
  try {
    const page = await fetchQueuePage(
      options.descriptor,
      options.pageOffset,
      limit,
      new AbortController().signal,
    );
    if (token !== playAllToken) return;
    if (page.tracks.length === 0) {
      showError(options.emptyMessage);
      return;
    }
    let startIndex = options.startIndex;
    if (options.trackId !== undefined) {
      const matched = page.tracks.findIndex(
        (track) => track.musicId === options.trackId,
      );
      if (matched < 0) {
        showError('The selected track is no longer available.');
        return;
      }
      startIndex = matched;
    }
    startIndex = Math.min(
      Math.max(Math.trunc(startIndex), 0),
      page.tracks.length - 1,
    );
    const source = createQueueSource(
      options.descriptor,
      {
        requested: limit,
        received: page.sourceCount ?? page.tracks.length,
        total: page.total,
        libraryVersion: page.libraryVersion,
      },
      options.pageOffset,
    );
    player.playAll(source, page.tracks, startIndex, options.label);
  } catch (error) {
    if (token === playAllToken) showError(describe(error));
  }
}

function updatePlayAllButton(): void {
  if (
    state.searchMode === 'artists' ||
    state.searchMode === 'playlists' ||
    state.searchMode === 'pins'
  ) {
    playAllButton.hidden = true;
    return;
  }
  const count =
    state.searchMode === 'tracks' ? state.trackTotal : state.total;
  const visible =
    playbackActionsAvailable() &&
    count > 0 &&
    !resultsLoading;
  playAllButton.hidden = !visible;
  if (!visible) return;

  playAllButton.disabled = playAllStarting;
  playAllLabel.textContent = playAllStarting ? 'Starting…' : 'Play all';
  const label =
    state.searchMode === 'tracks'
      ? 'Play all matching tracks'
      : 'Play all tracks in the matching albums';
  playAllButton.setAttribute('aria-label', label);
  playAllButton.title = label;
}

/** Start a Play-all queue for an arbitrary album/track query. */
async function playQueryAll(
  query: string,
  mode: 'albums' | 'tracks',
  label: string,
): Promise<void> {
  if (playAllStarting) return;
  if (!state.playbackEnabled) return;

  if (!state.session.authenticated) {
    state.pendingPlayAction = () => playQueryAll(query, mode, label);
    openLoginDialog();
    return;
  }

  const descriptor = {
    mode,
    q: query,
    sort: state.sort,
    order: state.order,
    seed: state.seed,
  };
  const token = ++playAllToken;
  playAllStarting = true;
  updatePlayAllButton();

  try {
    const response = await api.playbackTracks({
      ...descriptor,
      offset: 0,
      limit: state.pageSize,
    });
    if (token !== playAllToken) return;
    if (response.tracks.length === 0) {
      showError('No tracks were found for this search.');
      return;
    }
    const tracks = response.tracks.map(playerTrackFromSummary);
    const source = createQueueSource(descriptor, {
      requested: state.pageSize,
      received: tracks.length,
      total: response.total,
      libraryVersion: response.libraryVersion,
    });
    player.playAll(source, tracks, 0, label);
  } catch (error) {
    if (token === playAllToken) showError(describe(error));
  } finally {
    if (token === playAllToken) {
      playAllStarting = false;
      updatePlayAllButton();
    }
  }
}

async function playAllSearchResults(): Promise<void> {
  if (
    state.searchMode === 'artists' ||
    state.searchMode === 'playlists' ||
    state.searchMode === 'pins'
  ) {
    return;
  }
  const mode = state.searchMode === 'tracks' ? 'tracks' : 'albums';
  const count = mode === 'tracks' ? state.trackTotal : state.total;
  if (count <= 0) return;
  const label = state.q.trim() ? 'all matching tracks' : 'all tracks';
  await playQueryAll(state.q, mode, label);
}

/** Artist card Play: current search AND album artist. */
async function playArtistQuery(name: string): Promise<void> {
  await playQueryAll(
    albumArtistQueryFor(name),
    'albums',
    `artist “${name}”`,
  );
}

async function loadAlbumTracks(
  albumKey: string,
  query = '',
): Promise<TracksResponse> {
  const cacheKey = `${albumKey}\u0000${query}`;
  const cached = trackCache.get(cacheKey);
  if (cached) return cached;
  const response = await api.tracks(albumKey, query);
  trackCache.set(cacheKey, response);
  return response;
}

async function playAlbumNatively(
  album: AlbumSummary,
  query: string | null = null,
  index = 0,
  trackId?: number,
): Promise<void> {
  const pageOffset = pageStartForIndex(index);
  await startPagedQueue({
    descriptor: albumQueueDescriptor(album.key, query),
    pageOffset,
    startIndex: index - pageOffset,
    trackId,
    label: `album “${album.album}”`,
    emptyMessage: query
      ? 'No tracks in this album match the current search.'
      : 'No tracks were found for this album.',
  });
}

async function playAlbumTrackFromContext(
  context: AlbumTrackContext,
  track: Track,
  index: number,
): Promise<void> {
  const pageOffset = pageStartForIndex(index);
  await startPagedQueue({
    descriptor: albumQueueDescriptor(
      context.albumKey,
      context.playbackQuery,
    ),
    pageOffset,
    startIndex: index - pageOffset,
    trackId: track.id,
    label: `album “${context.album}”`,
    emptyMessage: context.playbackQuery
      ? 'No tracks in this album match the current search.'
      : 'No tracks were found for this album.',
  });
}

function handlePlayLink(
  event: MouseEvent,
  action: () => void | Promise<void>,
): void {
  player.keepQueueOpen();
  if (event.defaultPrevented) return;
  const modified =
    event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
  if (event.button !== 0 || modified) {
    // Modifier/middle clicks are the Audio Station handoff only when enabled.
    if (state.audioStationLinkEnabled) return;
    event.preventDefault();
    return;
  }
  if (!state.playbackEnabled) return;

  event.preventDefault();
  if (!state.session.authenticated) {
    state.pendingPlayAction = action;
    openLoginDialog();
    return;
  }
  Promise.resolve(action()).catch((error: unknown) => {
    showError(describe(error));
  });
}

function setLoginError(message: string | null): void {
  if (message) {
    loginError.textContent = message;
    loginError.hidden = false;
  } else {
    loginError.textContent = '';
    loginError.hidden = true;
  }
}

function openLoginDialog(message: string | null = null): void {
  if (!state.playbackEnabled) {
    showError('Synology sign-in is not configured.');
    return;
  }

  setLoginError(message);
  loginSubmit.disabled = false;
  loginSubmit.textContent = 'Sign in';

  try {
    const remembered = localStorage.getItem('happy-trails.dsm-user');
    if (remembered && !loginUsername.value) loginUsername.value = remembered;
  } catch {
    // localStorage may be unavailable; ignore.
  }

  if (!loginDialog.open) loginDialog.showModal();
  const focusTarget = loginUsername.value ? loginPassword : loginUsername;
  focusTarget.focus();
}

function closeLoginDialog(): void {
  if (loginDialog.open) loginDialog.close();
}

async function submitLogin(): Promise<void> {
  const username = loginUsername.value.trim();
  const password = loginPassword.value;
  if (!username || !password) {
    setLoginError('Enter your Synology username and password.');
    return;
  }

  loginSubmit.disabled = true;
  loginSubmit.textContent = 'Signing in…';
  setLoginError(null);

  try {
    const response = await api.login(username, password);
    state.session = response;
    deferPlayerSignOut = false;
    syncPlayerConfig();
    if (player.hasActivePlayback()) player.refreshPreload();
    renderSession();
    loginPassword.value = '';
    try {
      localStorage.setItem('happy-trails.dsm-user', response.account ?? username);
    } catch {
      // Ignore storage failures.
    }

    const pendingAction = state.pendingPlayAction;
    const resumePlayer = state.pendingPlayerResume;
    const target = state.pendingPlayUrl;
    state.pendingPlayAction = null;
    state.pendingPlayerResume = false;
    state.pendingPlayUrl = null;
    state.loginRequestedFromUrl = false;
    if (loginDialog.open) loginDialog.close();
    if (pendingAction) {
      Promise.resolve(pendingAction()).catch((pendingError: unknown) => {
        showError(describe(pendingError));
      });
      refreshAlbumCards(true);
      syncUrl();
      return;
    }
    if (resumePlayer) {
      player.play();
      refreshAlbumCards(true);
      syncUrl();
      return;
    }
    if (target) {
      window.location.assign(target);
      return;
    }
    // A plain sign-in can also restore playback interrupted by a connection
    // loss, when no play action or explicit resume is already pending.
    player.resumeAfterServerReconnect();
    refreshAlbumCards(true);
    syncUrl();
  } catch (error) {
    loginPassword.value = '';
    setLoginError(describe(error));
  } finally {
    loginSubmit.disabled = false;
    loginSubmit.textContent = 'Sign in';
  }
}

async function signOut(): Promise<void> {
  try {
    state.session = await api.logout();
    deferPlayerSignOut = false;
    player.clear();
    syncPlayerConfig();
    clearUserSessionUi();
  } catch (error) {
    showError(describe(error));
  }
}

function handleLoginDeepLink(): void {
  if (!state.loginRequestedFromUrl) return;
  state.loginRequestedFromUrl = false;

  if (!state.playbackEnabled) {
    showError('Synology sign-in is not configured.');
    return;
  }

  if (state.session.authenticated) {
    const target = state.pendingPlayUrl;
    state.pendingPlayUrl = null;
    if (target) window.location.assign(target);
    return;
  }

  openLoginDialog();
}

/* ------------------------------------------------------------------ */
/* Initial load                                                        */
/* ------------------------------------------------------------------ */

function applyFilterParams(
  params: URLSearchParams,
  options: { useStoredView?: boolean } = {},
): void {
  state.q = (params.get('q') ?? '').slice(0, 200);
  const sort = params.get('sort');
  state.sort = isSortKey(sort) ? sort : 'added';
  const order = params.get('order');
  state.order = isSortOrder(order) ? order : 'desc';
  const seed = Number(params.get('seed') ?? '');
  state.seed =
    Number.isSafeInteger(seed) && seed >= 0 && seed <= MAX_RANDOM_SEED
      ? seed
      : 0;
  const view = params.get('view');
  state.searchMode =
    view === 'tracks'
      ? 'tracks'
      : view === 'artists'
        ? 'artists'
        : view === 'playlists'
          ? 'playlists'
          : view === 'pins'
            ? 'pins'
            : 'albums';
  state.selectedPlaylistId =
    state.searchMode === 'playlists'
      ? params.get('playlist')?.trim() || null
      : null;
  state.selectedPlaylist = null;
  playlistHistoryPushed = false;
  const layout = params.get('layout');
  state.albumView = isAlbumView(layout)
    ? layout
    : options.useStoredView
      ? loadAlbumView()
      : 'grid';
  if (!options.useStoredView) saveAlbumView(state.albumView);
  searchInput.value = state.q;
  updateSortControl();
  renderViewSwitch();
  syncSelectionsFromQuery();
  renderSearchMode();
}

/**
 * Apply the entity addressed by the pathname. Playlist paths switch the view;
 * album paths return the key the caller should open once the library is ready.
 */
function applyEntityPath(options: { canonicalize?: boolean } = {}): string | null {
  const entity = parseAppPath(location.pathname);

  if (entity.kind === 'playlist') {
    state.searchMode = 'playlists';
    state.selectedPlaylistId = entity.id;
    state.selectedPlaylist = null;
    state.playlistTracks = [];
    state.playlistTotal = 0;
    playlistHistoryPushed = false;
    renderSearchMode();
    return null;
  }

  if (entity.kind === 'album') return entity.key;

  if (options.canonicalize && isPlaylistPath(location.pathname)) {
    // The key did not decode to a playlist id; fall back to the current view.
    showError('This playlist link is not valid.');
    history.replaceState(history.state, '', buildFilterUrl());
  }
  return null;
}

function readFilterState(): void {
  applyFilterParams(new URLSearchParams(location.search));
  applyEntityPath();
}

function readUrlState(): void {
  const params = new URLSearchParams(location.search);
  applyFilterParams(params, { useStoredView: true });

  const entity = parseAppPath(location.pathname);
  const albumKey = applyEntityPath({ canonicalize: true });

  // Legacy `?view=playlists&playlist=<id>` links move the id into the path.
  const legacyPlaylistId =
    entity.kind === 'app' &&
    state.searchMode === 'playlists' &&
    state.selectedPlaylistId !== null &&
    isPlaylistId(state.selectedPlaylistId)
      ? state.selectedPlaylistId
      : null;
  if (legacyPlaylistId !== null) {
    history.replaceState(history.state, '', playlistPath(legacyPlaylistId));
  } else if (
    !params.has('layout') &&
    state.albumView !== 'grid' &&
    entity.kind !== 'playlist'
  ) {
    // Make the initial history entry reflect the remembered view mode,
    // without dropping deep-link parameters or adding a history entry.
    params.set('layout', state.albumView);
    history.replaceState(
      history.state,
      '',
      `${location.pathname}?${params.toString()}`,
    );
  }

  if (albumKey !== null) pendingAlbumKey = albumKey;

  const login = params.get('login') === '1';
  const playTrackId = params.get('playTrack');
  const playKey = params.get('play');
  const playQuery = params.get('playQuery');
  if (login && playTrackId && /^\d+$/.test(playTrackId)) {
    state.loginRequestedFromUrl = true;
    state.pendingPlayUrl = `/play/track/${encodeURIComponent(playTrackId)}`;
  } else if (login && playKey) {
    state.loginRequestedFromUrl = true;
    state.pendingPlayUrl = `/play/${encodeURIComponent(playKey)}${
      playQuery ? `?q=${encodeURIComponent(playQuery)}` : ''
    }`;
  }
}

function albumFromHistoryState(): AlbumSummary | null {
  const candidate = (history.state as { album?: unknown } | null)?.album;
  if (!candidate || typeof candidate !== 'object') return null;
  const album = candidate as Partial<AlbumSummary>;
  if (
    typeof album.key !== 'string' ||
    typeof album.album !== 'string' ||
    typeof album.artist !== 'string'
  ) {
    return null;
  }
  return album as AlbumSummary;
}

function currentUrl(): string {
  return `${location.pathname}${location.search}`;
}

/**
 * Compare only the search/filter portion of a URL. An album path is a modal
 * overlay on the underlying listing, so moving between `/` and `/album/<key>`
 * with the same query is not a filter change.
 */
function filterStateUrl(url: string): string {
  const parsed = new URL(url, window.location.origin);
  const pathname = isAlbumPath(parsed.pathname) ? '/' : parsed.pathname;
  return `${pathname}${parsed.search}`;
}

function buildFilterParams(): URLSearchParams {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.sort !== 'added') params.set('sort', state.sort);
  if (state.sort === 'random') {
    params.set('seed', String(state.seed));
  } else if (state.order !== 'desc') {
    params.set('order', state.order);
  }
  if (state.searchMode === 'tracks') {
    params.set('view', 'tracks');
  } else if (state.searchMode === 'artists') {
    params.set('view', 'artists');
  } else if (state.searchMode === 'playlists') {
    params.set('view', 'playlists');
    if (state.selectedPlaylistId) {
      params.set('playlist', state.selectedPlaylistId);
    }
  } else if (state.searchMode === 'pins') {
    params.set('view', 'pins');
  }
  if (state.albumView !== 'grid') params.set('layout', state.albumView);
  return params;
}

/** Search URL regardless of any album currently open in the dialog. */
function buildSearchUrl(): string {
  const query = buildFilterParams().toString();
  return query ? `/?${query}` : '/';
}

function absoluteUrl(path: string): string {
  return new URL(path, window.location.origin).toString();
}

/** Whether the current listing has state worth sharing as a search link. */
function searchShareable(): boolean {
  if (state.searchMode === 'playlists' || state.searchMode === 'pins') {
    return false;
  }
  return (
    state.q.trim().length > 0 ||
    state.sort !== 'added' ||
    state.order !== 'desc' ||
    state.seed !== 0 ||
    state.searchMode !== 'albums' ||
    state.albumView !== 'grid'
  );
}

function updateSearchShareControl(): void {
  shareSearchButton.hidden = !searchShareable();
}

function searchShareTitle(): string {
  const query = state.q.trim();
  return query ? `Happy Trails — ${query}` : 'Happy Trails';
}

function buildFilterUrl(): string {
  // An open album keeps the underlying search state in the query string.
  // A playlist detail is a whole view and carries no filter state.
  const playlistDetail =
    currentAlbum === null &&
    state.searchMode === 'playlists' &&
    state.selectedPlaylistId !== null;
  const path =
    currentAlbum !== null
      ? albumPath(currentAlbum.key)
      : playlistDetail
        ? playlistPath(state.selectedPlaylistId as string)
        : '/';
  if (playlistDetail) return path;
  const query = buildFilterParams().toString();
  return query ? `${path}?${query}` : path;
}

interface SyncUrlOptions {
  push?: boolean;
  /** undefined preserves the current history state; null clears the modal. */
  album?: AlbumSummary | null;
}

function withPageTitleBrand(title: string): string {
  if (title === 'Happy Trails' || title.endsWith(' — Happy Trails')) {
    return title;
  }
  return `${title} — Happy Trails`;
}

function pageTitle(): string {
  if (currentAlbum) {
    return withPageTitleBrand(
      `${currentAlbum.album} — ${currentAlbum.artist}`,
    );
  }
  if (state.searchMode === 'pins') {
    return 'Pins — Happy Trails';
  }
  if (state.searchMode === 'playlists' && state.selectedPlaylistId !== null) {
    const playlist = state.selectedPlaylist;
    return playlist?.library === 'shared'
      ? withPageTitleBrand(playlist.name)
      : 'Playlist — Happy Trails';
  }
  const query = state.q.trim();
  return query ? withPageTitleBrand(query) : 'Happy Trails';
}

function updateDocumentTitle(): void {
  const title = pageTitle();
  if (document.title !== title) document.title = title;
}

/**
 * Chromium can restore a stale browser tab title from the session-history
 * entry during a same-document traversal, while `document.title` keeps the
 * value we set before calling `history.back()`. Assigning the same string to
 * `document.title` is a no-op in Blink, so replace the <title> text to force
 * the browser tab title to refresh from the current page title.
 */
function syncDocumentTitleAfterTraversal(): void {
  const title = pageTitle();
  const titleElement = document.querySelector('title');
  if (document.title !== title) {
    document.title = title;
    return;
  }
  if (titleElement !== null) titleElement.textContent = title;
}

function syncUrl(options: SyncUrlOptions = {}): void {
  const url = buildFilterUrl();
  let nextState: unknown = history.state;
  if (options.album !== undefined) {
    nextState = options.album === null ? null : { album: options.album };
  }

  if (options.push) {
    history.pushState(nextState, '', url);
  } else {
    history.replaceState(nextState, '', url);
  }
  lastSyncedUrl = currentUrl();
  updateDocumentTitle();
}

/** Record a search/filter/sort state without changing the open album modal. */
function pushFilterState(): boolean {
  const url = buildFilterUrl();
  if (url === currentUrl() && albumFromHistoryState() === null) {
    updateDocumentTitle();
    return false;
  }
  history.pushState(null, '', url);
  lastSyncedUrl = currentUrl();
  updateDocumentTitle();
  return true;
}

function handlePopState(): void {
  if (searchDialog.open) closeSearchDialog();

  const url = currentUrl();
  const filtersChanged =
    lastSyncedUrl === '' ||
    filterStateUrl(url) !== filterStateUrl(lastSyncedUrl);
  lastSyncedUrl = url;

  if (filtersChanged) {
    readFilterState();
    renderFacets();
    renderRegions();
    renderSeries();
    renderActiveFilters();
  }

  const entity = parseAppPath(location.pathname);
  const album = albumFromHistoryState();
  if (entity.kind === 'album') {
    if (album?.key === entity.key) {
      void openAlbum(album, { recordHistory: false });
    } else {
      // A history entry created by a direct shared link carries no summary.
      void openAlbumByKey(entity.key);
    }
  } else if (dialog.open) {
    closeDialogWithoutHistory();
  }

  if (filtersChanged) {
    window.scrollTo({ top: 0 });
    void loadResults(true);
  }
  syncDocumentTitleAfterTraversal();
}

async function loadLibrary(): Promise<void> {
  window.clearTimeout(retryTimer);
  renderCurrentSkeletons();
  setSummary('Loading library…');

  const sessionAtRequest = state.session;
  try {
    const status = await api.status();
    renderStats(status);
    state.playbackEnabled = status.playbackEnabled === true;
    state.audioStationLinkEnabled = status.audioStationLinkEnabled === true;
    state.screenWakeLockEnabled = status.screenWakeLockEnabled === true;
    if (state.session === sessionAtRequest) {
      applyServerSession(
        status.authenticated === true,
        status.account ?? null,
      );
    }
    syncPlayerConfig();
    state.serverVersion = status.libraryVersion;
    state.libraryReady = status.ready;
    state.libraryRefreshing = status.refreshing;
    renderSession();
    updateRefreshControl();

    if (!status.ready) {
      renderCurrentSkeletons(0);
      setSummary('Waiting for the library…');
      showError(
        status.error
          ? status.error
          : 'The library is still being indexed. Retrying…',
      );
      retryTimer = window.setTimeout(() => void loadLibrary(), 3000);
      return;
    }

    const response = await api.genres();
    const facetsVersion = response.libraryVersion;
    state.facets = response.genres;
    state.facetByKey = new Map(
      response.genres.map((genre) => [genre.key, genre]),
    );
    state.regionFacets = response.regions;
    state.regionByKey = new Map(
      response.regions.map((region) => [region.key, region]),
    );
    state.seriesFacets = response.series;
    state.totalAlbums = response.totalAlbums;
    renderFacets();
    renderRegions();
    renderSeries();
    hideError();
    const resultsVersion = await loadResults(true);
    if (resultsVersion !== null) {
      state.loadedVersion = Math.min(facetsVersion, resultsVersion);
    }
    updateRefreshControl();
    restorePendingAlbum();
  } catch (error) {
    state.libraryReady = false;
    renderCurrentSkeletons(0);
    setSummary('Unable to load the library');
    showError(describe(error));
    updateRefreshControl();
    retryTimer = window.setTimeout(() => void loadLibrary(), 5000);
  }
}

function renderStats(status: StatusResponse): void {
  state.totalAlbums = status.albumCount;
  state.totalTracks = status.trackCount;
  state.pageSize = status.pageSize;
  state.coverflowIntervalMs = status.coverflowIntervalMs;
  state.searchHistoryLimit = status.searchHistoryLimit;
  statsEl.textContent = `${formatCount(status.albumCount)} albums · ${formatCount(status.trackCount)} tracks`;
  statsEl.title = status.lastRefreshed
    ? `Library indexed ${formatDateTime(status.lastRefreshed)}`
    : '';
}

/* ------------------------------------------------------------------ */
/* Albums                                                              */
/* ------------------------------------------------------------------ */

/** Whether another album page is worth requesting. */
function albumHasMore(): boolean {
  return (
    state.albums.length > 0 &&
    !albumPagesExhausted &&
    albumPageOffset < state.total
  );
}

async function loadAlbums(reset: boolean): Promise<number | null> {
  albumAbort?.abort();
  const controller = new AbortController();
  albumAbort = controller;
  const sequence = ++requestSequence;

  albumsLoading = true;
  resultsLoading = true;
  updatePlayAllButton();
  if (reset) {
    state.albums = [];
    state.fallback = null;
    loadMoreButton.hidden = true;
    emptyState.hidden = true;
    mapNeedsFit = true;
    renderAlbumSkeletons();
  }
  setSummary(reset ? 'Loading…' : `Loading more of ${formatCount(state.total)}…`);
  loadMoreButton.disabled = true;
  const offset = reset ? 0 : albumPageOffset;

  try {
    const response = await api.albums(
      {
        q: state.q,
        sort: state.sort,
        order: state.order,
        seed: state.seed,
        offset,
        limit: state.pageSize,
      },
      controller.signal,
    );
    if (sequence !== requestSequence) return null;

    state.total = response.total;
    state.fallback = response.fallback ?? null;
    state.albums = reset
      ? uniqueAlbums(response.albums)
      : appendUniqueAlbums(state.albums, response.albums);
    albumPageOffset = offset + response.albums.length;
    albumPagesExhausted = response.albums.length === 0;
    state.libraryReady = true;
    if (
      state.serverVersion === null ||
      response.libraryVersion > state.serverVersion
    ) {
      state.serverVersion = response.libraryVersion;
    }
    hideError();
    renderAlbums();
    updateRefreshControl();
    return response.libraryVersion;
  } catch (error) {
    if (sequence !== requestSequence || controller.signal.aborted) {
      return null;
    }
    showError(describe(error));
    if (reset) {
      state.albums = [];
      state.total = 0;
      albumPageOffset = 0;
      albumPagesExhausted = false;
      renderAlbums();
      // An API failure is not the same thing as an empty result set.
      emptyState.hidden = true;
    }
    updateRefreshControl();
    return null;
  } finally {
    if (albumAbort === controller) {
      albumAbort = null;
      albumsLoading = false;
    }
    if (sequence === requestSequence) {
      resultsLoading = false;
      updatePlayAllButton();
      albumGrid.removeAttribute('aria-busy');
      coverflowEl.removeAttribute('aria-busy');
      loadMoreButton.disabled = false;
      updateRefreshControl();
    }
  }
}

/** Load one page of the Artists view. */
async function loadArtists(reset: boolean): Promise<number | null> {
  artistAbort?.abort();
  const controller = new AbortController();
  artistAbort = controller;
  const sequence = ++requestSequence;

  resultsLoading = true;
  updatePlayAllButton();
  if (reset) {
    state.artists = [];
    state.fallback = null;
    loadMoreButton.hidden = true;
    emptyState.hidden = true;
    renderArtistSkeletons();
  }
  setSummary(reset ? 'Loading…' : `Loading more of ${formatCount(state.artistTotal)}…`);
  loadMoreButton.disabled = true;

  try {
    const response = await api.artists(
      {
        q: state.q,
        offset: reset ? 0 : state.artists.length,
        limit: state.pageSize,
      },
      controller.signal,
    );
    if (sequence !== requestSequence) return null;

    state.artistTotal = response.total;
    state.fallback = response.fallback ?? null;
    state.artists = reset
      ? response.artists
      : [...state.artists, ...response.artists];
    state.libraryReady = true;
    if (
      state.serverVersion === null ||
      response.libraryVersion > state.serverVersion
    ) {
      state.serverVersion = response.libraryVersion;
    }
    renderArtists();
    renderSearchMode();
    hideError();
    updateRefreshControl();
    return response.libraryVersion;
  } catch (error) {
    if (sequence !== requestSequence || controller.signal.aborted) {
      return null;
    }
    showError(describe(error));
    if (reset) {
      state.artists = [];
      state.artistTotal = 0;
      renderArtists();
      // An API failure is not an empty result set.
      emptyState.hidden = true;
    }
    updateRefreshControl();
    return null;
  } finally {
    if (artistAbort === controller) artistAbort = null;
    if (sequence === requestSequence) {
      resultsLoading = false;
      updatePlayAllButton();
      artistsView.removeAttribute('aria-busy');
      loadMoreButton.disabled = false;
      updateRefreshControl();
    }
  }
}

/** Fielded query term matching one artist credit. */
function artistTermFor(name: string): string {
  const escaped = name.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `artist:"${escaped}"`;
}

/** Fielded query term matching one parsed album artist exactly. */
function albumArtistTermFor(name: string): string {
  const escaped = name.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `albumartist:=="${escaped}"`;
}

/** Whether an AST node is a top-level conjunction containing an exact albumartist term. */
function hasAlbumArtistConjunct(node: SearchNode, artistKey: string): boolean {
  if (node.kind === 'term') {
    return (
      node.field === 'albumartist' &&
      node.wholeField === true &&
      foldAlnum(node.value).trim() === artistKey
    );
  }
  if (node.kind === 'and') {
    return (
      hasAlbumArtistConjunct(node.left, artistKey) ||
      hasAlbumArtistConjunct(node.right, artistKey)
    );
  }
  // Terms inside OR or NOT do not make the albumartist constraint redundant.
  return false;
}

function queryConstrainsAlbumArtist(query: string, artistKey: string): boolean {
  const ast = parseSearchQuery(query);
  return ast ? hasAlbumArtistConjunct(ast, artistKey) : false;
}

/** Query that applies this album artist on top of the current search. */
function albumArtistQueryFor(name: string): string {
  const term = albumArtistTermFor(name);
  const current = state.q.trim();
  if (!current) return term;
  if (queryConstrainsAlbumArtist(current, foldAlnum(name).trim())) {
    return current;
  }
  return `(${current}) AND ${term}`;
}

/** Artist card click: keep the search, add albumartist:, and show Albums. */
function openArtistSearch(name: string): void {
  const query = albumArtistQueryFor(name);
  if (state.searchMode !== 'albums') {
    state.q = query;
    searchInput.value = query;
    syncSelectionsFromQuery();
    rememberSearchQuery(query);
    setSearchMode('albums');
    return;
  }
  navigateToSearch(query);
}

function renderArtistSkeletons(count = SKELETON_COUNT): void {
  artistsView.hidden = false;
  if (count === 0) {
    artistsView.replaceChildren();
    artistsView.removeAttribute('aria-busy');
    return;
  }

  artistsView.setAttribute('aria-busy', 'true');
  artistsView.replaceChildren(
    el(
      'div',
      { class: 'album-grid artists-grid' },
      ...Array.from({ length: count }, () =>
        el(
          'div',
          { class: 'album-card skeleton-card', 'aria-hidden': 'true' },
          el('div', { class: 'skeleton-cover' }),
          el(
            'div',
            { class: 'skeleton-lines' },
            el('div', { class: 'skeleton-line skeleton-line-lg' }),
            el('div', { class: 'skeleton-line skeleton-line-sm' }),
          ),
        ),
      ),
    ),
  );
}

function renderArtistCard(artist: ArtistFacet): HTMLElement {
  const cover = el('span', { class: 'cover' });
  cover.style.setProperty('--cover-hue', String(hashString(artist.name) % 360));
  cover.append(
    el('span', {
      class: 'cover-initials',
      text: playlistInitials(artist.name),
    }),
  );

  const info = el(
    'span',
    { class: 'album-info' },
    el('span', { class: 'album-title', text: artist.name }),
    el('span', {
      class: 'album-meta',
      text: `${formatCount(artist.albumCount)} ${artist.albumCount === 1 ? 'album' : 'albums'} · ${formatCount(artist.trackCount)} ${artist.trackCount === 1 ? 'track' : 'tracks'}`,
    }),
  );
  const open = el(
    'button',
    {
      class: 'album-open',
      type: 'button',
      title: `Search for ${artist.name}`,
      'aria-label': `Search for ${artist.name}`,
    },
    cover,
    info,
  );
  open.addEventListener('click', () => openArtistSearch(artist.name));

  const tags = el('div', { class: 'album-genres tag-list' });
  if (playbackActionsAvailable()) {
    const play = el(
      'button',
      {
        class: 'chip album-play',
        type: 'button',
        title: `Play ${artist.name}`,
        'aria-label': `Play ${artist.name}`,
      },
      playIcon(),
      el('span', { text: 'Play' }),
    );
    play.addEventListener('click', () => void playArtistQuery(artist.name));
    tags.append(play);
  }

  return el('article', { class: 'album-card artist-card' }, open, tags);
}

function renderArtists(): void {
  artistsView.hidden = false;
  artistsView.removeAttribute('aria-busy');
  artistsView.replaceChildren(
    el(
      'div',
      { class: 'album-grid artists-grid' },
      ...state.artists.map(renderArtistCard),
    ),
  );
  emptyState.hidden = state.artists.length > 0;
  loadMoreButton.hidden =
    state.artists.length === 0 || state.artists.length >= state.artistTotal;
  updateSummary();
  updatePlayAllButton();
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const s = saturation / 100;
  const l = lightness / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const sector = hue / 60;
  const x = chroma * (1 - Math.abs((sector % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (sector < 1) {
    r = chroma;
    g = x;
  } else if (sector < 2) {
    r = x;
    g = chroma;
  } else if (sector < 3) {
    g = chroma;
    b = x;
  } else if (sector < 4) {
    g = x;
    b = chroma;
  } else if (sector < 5) {
    r = x;
    b = chroma;
  } else {
    r = chroma;
    b = x;
  }
  const base = l - chroma / 2;
  const channel = (value: number): string =>
    Math.round((value + base) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/** Placeholder accent matching the grid covers' key-derived hue. */
function coverAccent(key: string): string {
  return hslToHex(hashString(key) % 360, 42, 38);
}

/* ------------------------------------------------------------------ */
/* Cover Flow full screen and slideshow                                */
/* ------------------------------------------------------------------ */

/** Start loading the next page when this close to the loaded end. */
const COVERFLOW_PREFETCH_AHEAD = 3;
/** Inline card cap outside full screen; full screen lets the viewport decide. */
const COVERFLOW_CARD_SIZE = 360;
/**
 * Effectively no cap in full screen. The component still limits the card to
 * 32% of the width and 57% of the height, so it always fits the viewport.
 */
const COVERFLOW_FULLSCREEN_CARD_SIZE = 100_000;

/** The card cap for the current mode. */
function coverflowCardSizeLimit(): number {
  return isCoverflowFullscreen()
    ? COVERFLOW_FULLSCREEN_CARD_SIZE
    : COVERFLOW_CARD_SIZE;
}

let coverflowExpanded = false;
let coverflowSlideshowActive = false;
let coverflowWakeLockHeld = false;
let coverflowSlideshowTimer: number | null = null;

function isCoverflowNativeFullscreen(): boolean {
  return document.fullscreenElement === coverflowWrap;
}

function isCoverflowFullscreen(): boolean {
  return isCoverflowNativeFullscreen() || coverflowExpanded;
}

function shouldHoldCoverflowWakeLock(): boolean {
  return (
    state.screenWakeLockEnabled &&
    state.searchMode === 'albums' &&
    state.albumView === 'coverflow' &&
    isCoverflowFullscreen()
  );
}

function syncCoverflowWakeLock(): void {
  const hold = shouldHoldCoverflowWakeLock();
  if (hold === coverflowWakeLockHeld) return;
  coverflowWakeLockHeld = hold;
  if (hold) acquireScreenWakeLock();
  else releaseScreenWakeLock();
}

function syncCoverflowFullscreenButton(): void {
  const active = isCoverflowFullscreen();
  coverflowFullscreenButton.textContent = active
    ? 'Exit full screen'
    : 'Full screen';
  coverflowFullscreenButton.title = active
    ? 'Exit full screen'
    : 'Enter full screen';
  coverflowFullscreenButton.setAttribute(
    'aria-label',
    active ? 'Exit full screen' : 'Enter full screen',
  );
}

function clearCoverflowSlideTimer(): void {
  if (coverflowSlideshowTimer !== null) {
    window.clearTimeout(coverflowSlideshowTimer);
    coverflowSlideshowTimer = null;
  }
}

function canRunCoverflowSlideshow(): boolean {
  return (
    coverflowSlideshowActive &&
    state.searchMode === 'albums' &&
    state.albumView === 'coverflow' &&
    isCoverflowFullscreen() &&
    !document.hidden &&
    !dialog.open &&
    coverflow !== null &&
    state.albums.length > 0
  );
}

function scheduleCoverflowSlide(): void {
  clearCoverflowSlideTimer();
  if (!canRunCoverflowSlideshow()) return;
  coverflowSlideshowTimer = window.setTimeout(() => {
    coverflowSlideshowTimer = null;
    void advanceCoverflowSlide();
  }, state.coverflowIntervalMs);
}

/** Schedule only when nothing is pending, so appended pages do not reset it. */
function ensureCoverflowSlideTimer(): void {
  if (coverflowSlideshowTimer === null) scheduleCoverflowSlide();
}

function maybePrefetchCoverflow(): void {
  if (!canRunCoverflowSlideshow() || albumsLoading || !albumHasMore()) {
    return;
  }
  const flow = coverflow;
  if (!flow) return;
  const index = flow.state.selectedIndex;
  const count = flow.state.itemCount;
  if (count > 0 && index >= count - COVERFLOW_PREFETCH_AHEAD) {
    void loadAlbums(false);
  }
}

async function advanceCoverflowSlide(): Promise<void> {
  if (!canRunCoverflowSlideshow() || coverflow === null) return;
  if (albumsLoading) {
    // A prefetch is in flight; try again after the current album's interval.
    scheduleCoverflowSlide();
    return;
  }

  const flow = coverflow;
  const index = flow.state.selectedIndex;
  if (index < 0) {
    scheduleCoverflowSlide();
    return;
  }
  const count = flow.state.itemCount;

  if (index + 1 < count) {
    flow.next();
    maybePrefetchCoverflow();
    scheduleCoverflowSlide();
    return;
  }

  // At the end of the loaded pages: fetch the next page, then advance.
  if (albumHasMore()) {
    const before = count;
    await loadAlbums(false);
    if (flow !== coverflow || !canRunCoverflowSlideshow()) return;
    if (
      flow.state.itemCount > before &&
      flow.state.selectedIndex + 1 < flow.state.itemCount
    ) {
      flow.next();
      maybePrefetchCoverflow();
    }
    scheduleCoverflowSlide();
    return;
  }

  // The whole query has been traversed; loop back to the first album.
  const firstId = coverflowIds[0];
  if (firstId) flow.select(firstId, true);
  scheduleCoverflowSlide();
}

function startCoverflowSlideshow(): void {
  if (
    state.searchMode !== 'albums' ||
    state.albumView !== 'coverflow' ||
    !isCoverflowFullscreen()
  ) {
    return;
  }
  coverflowSlideshowActive = true;
  scheduleCoverflowSlide();
}

function stopCoverflowSlideshow(): void {
  coverflowSlideshowActive = false;
  clearCoverflowSlideTimer();
}

function setCoverflowExpanded(value: boolean): void {
  coverflowExpanded = value;
  coverflowWrap.classList.toggle('is-expanded', value);
  document.body.classList.toggle('coverflow-expanded', value);
  syncCoverflowFullscreenButton();
  if (value) {
    refreshCoverflowCardSize();
    startCoverflowSlideshow();
  } else {
    if (!isCoverflowNativeFullscreen()) stopCoverflowSlideshow();
    refreshCoverflowCardSize();
  }
  syncCoverflowWakeLock();
}

/**
 * Recreate the carousel so it picks up the full-screen card cap (the size is
 * fixed per instance). The selected album and the pending timer are preserved
 * by the callers.
 */
function refreshCoverflowCardSize(): void {
  if (!coverflow) return;
  const selectedKey = coverflow.state.selectedId ?? undefined;
  disposeCoverflow();
  renderCoverflow(selectedKey);
}

function toggleCoverflowFullscreen(): void {
  if (isCoverflowNativeFullscreen()) {
    void document.exitFullscreen().then(
      () => syncCoverflowWakeLock(),
      () => syncCoverflowWakeLock(),
    );
    return;
  }
  if (coverflowExpanded) {
    setCoverflowExpanded(false);
    return;
  }
  if (state.searchMode !== 'albums' || state.albumView !== 'coverflow') return;

  const request = coverflowWrap.requestFullscreen?.();
  if (request) {
    request.then(
      () => syncCoverflowWakeLock(),
      () => setCoverflowExpanded(true),
    );
  } else {
    setCoverflowExpanded(true);
  }
}

function exitCoverflowFullscreen(): void {
  if (isCoverflowNativeFullscreen()) {
    void document.exitFullscreen().then(
      () => syncCoverflowWakeLock(),
      () => syncCoverflowWakeLock(),
    );
  }
  if (coverflowExpanded) setCoverflowExpanded(false);
  stopCoverflowSlideshow();
  syncCoverflowWakeLock();
}

function handleCoverflowFullscreenChange(): void {
  if (isCoverflowNativeFullscreen()) {
    coverflowExpanded = false;
    coverflowWrap.classList.remove('is-expanded');
    document.body.classList.remove('coverflow-expanded');
    syncCoverflowFullscreenButton();
    refreshCoverflowCardSize();
    startCoverflowSlideshow();
    syncCoverflowWakeLock();
    return;
  }
  if (!coverflowExpanded) stopCoverflowSlideshow();
  refreshCoverflowCardSize();
  syncCoverflowFullscreenButton();
  syncCoverflowWakeLock();
}

function handleCoverflowVisibilityChange(): void {
  if (document.hidden) {
    clearCoverflowSlideTimer();
  } else {
    ensureCoverflowSlideTimer();
  }
}

/** Pause the slideshow while an album dialog is open, then resume on close. */
function openCoverflowAlbum(album: AlbumSummary): void {
  clearCoverflowSlideTimer();
  void openAlbum(album);
}

function coverflowItems(): CoverflowItem[] {
  return state.albums.map((album) => ({
    id: album.key,
    title: album.album,
    subtitle: [album.artist, album.year === null ? '' : String(album.year)]
      .filter(Boolean)
      .join(' · '),
    artwork: `/api/albums/${encodeURIComponent(album.key)}/cover`,
    accent: coverAccent(album.key),
  }));
}

function renderCoverflowCaption(album: AlbumSummary | undefined): void {
  if (!album) {
    coverflowCaption.hidden = true;
    coverflowCaption.replaceChildren();
    return;
  }

  const title = el('button', {
    class: 'coverflow-caption-title',
    type: 'button',
    text: album.album,
    'aria-haspopup': 'dialog',
    'aria-label': `Open ${album.album} by ${album.artist}`,
  });
  title.addEventListener('click', () => openCoverflowAlbum(album));

  const meta: Array<Node | string> = [
    ...artistNodes(album.artists, album.artist),
  ];
  if (album.year !== null) meta.push(' · ', String(album.year));

  coverflowCaption.replaceChildren(
    title,
    el('span', { class: 'coverflow-caption-meta' }, ...meta),
  );
  coverflowCaption.hidden = false;
}

function disposeCoverflow(): void {
  coverflow?.dispose();
  coverflow = null;
  coverflowIds = [];
  coverflowEl.replaceChildren();
  coverflowEl.removeAttribute('aria-busy');
  renderCoverflowCaption(undefined);
}

function renderCoverflowStatus(text: string | null): void {
  disposeCoverflow();
  if (text === null) return;
  coverflowEl.setAttribute('aria-busy', 'true');
  coverflowEl.append(
    el(
      'p',
      { class: 'coverflow-status' },
      el('span', { class: 'spinner', 'aria-hidden': 'true' }),
      el('span', { text }),
    ),
  );
}

function renderAlbumSkeletons(count = SKELETON_COUNT): void {
  if (state.albumView === 'map') return;
  if (state.albumView === 'coverflow') {
    renderCoverflowStatus(count === 0 ? null : 'Loading albums…');
    return;
  }
  renderSkeletons(count);
}

function selectedCoverflowAlbum(): AlbumSummary | undefined {
  const selectedId = coverflow?.state.selectedId;
  if (!selectedId) return undefined;
  return state.albums.find((album) => album.key === selectedId);
}

function coverflowOptions(
  items: readonly CoverflowItem[],
  selectedKey?: string,
): CoverflowOptions {
  return {
    items,
    ...(selectedKey ? { selectedId: selectedKey } : {}),
    label: 'Album covers',
    reflection: true,
    maxCardSize: coverflowCardSizeLimit(),
    onSelect: (item, _index, reason) => {
      renderCoverflowCaption(
        state.albums.find((candidate) => candidate.key === item.id),
      );
      // Manual browsing restarts the countdown; API advances and appended
      // pages leave the pending timer alone.
      if (reason !== 'api' && reason !== 'items') {
        scheduleCoverflowSlide();
        maybePrefetchCoverflow();
      }
    },
    onAction: (item) => {
      const album = state.albums.find((candidate) => candidate.key === item.id);
      if (album) openCoverflowAlbum(album);
    },
  };
}

function reportCoverflowError(error: unknown): void {
  showError(describe(error));
}

function renderCoverflow(selectedKey?: string): void {
  coverflowEl.removeAttribute('aria-busy');
  if (state.albums.length === 0) {
    disposeCoverflow();
    stopCoverflowSlideshow();
    return;
  }

  const items = coverflowItems();
  if (coverflow) {
    const applied = applyCoverflowItems(
      coverflow,
      items,
      reportCoverflowError,
    );
    if (applied !== null) {
      coverflowIds = applied.map((item) => item.id);
    }
    renderCoverflowCaption(selectedCoverflowAlbum());
    ensureCoverflowSlideTimer();
    return;
  }

  coverflowEl.replaceChildren();
  let accepted: CoverflowItem[] = items;
  try {
    coverflow = new Coverflow(
      coverflowEl,
      coverflowOptions(items, selectedKey),
    );
  } catch (error) {
    if (!isDuplicateCoverIdError(error)) reportCoverflowError(error);
    const unique = uniqueCoverflowItems(items);
    coverflowEl.replaceChildren();
    try {
      coverflow = new Coverflow(
        coverflowEl,
        coverflowOptions(unique, selectedKey),
      );
      accepted = unique;
    } catch {
      coverflow = null;
      return;
    }
  }
  coverflowIds = accepted.map((item) => item.id);
  renderCoverflowCaption(selectedCoverflowAlbum());
  ensureCoverflowSlideTimer();
}

function renderAlbums(): void {
  if (state.searchMode === 'albums' && state.albumView === 'map') {
    emptyState.hidden = state.albums.length > 0;
    loadMoreButton.hidden = !albumHasMore();
    updateSummary();
    renderActiveFilters();
    if (albumMap) {
      const fit = mapNeedsFit;
      mapNeedsFit = false;
      albumMap.setAlbums(albumsForMap(), fit);
    } else {
      void ensureAlbumMap();
    }
    return;
  }

  if (state.searchMode === 'albums' && state.albumView === 'coverflow') {
    renderCoverflow();
  } else {
    albumGrid.replaceChildren(...state.albums.map(renderAlbumCard));
  }
  emptyState.hidden = state.albums.length > 0;
  loadMoreButton.hidden = !albumHasMore();
  updateSummary();
  renderActiveFilters();
}

async function loadTrackResults(reset: boolean): Promise<number | null> {
  trackAbort?.abort();
  const controller = new AbortController();
  trackAbort = controller;
  const sequence = ++requestSequence;
  resultsLoading = true;
  updatePlayAllButton();

  if (reset) {
    state.tracks = [];
    state.fallback = null;
    loadMoreButton.hidden = true;
    emptyState.hidden = true;
    renderTrackSkeletons();
  }
  setSummary(
    reset ? 'Loading…' : `Loading more of ${formatCount(state.trackTotal)}…`,
  );
  loadMoreButton.disabled = true;

  try {
    const response = await api.searchTracks(
      {
        q: state.q,
        sort: state.sort,
        order: state.order,
        seed: state.seed,
        offset: reset ? 0 : state.tracks.length,
        limit: state.pageSize,
      },
      controller.signal,
    );
    if (sequence !== requestSequence) return null;

    state.trackTotal = response.total;
    state.fallback = response.fallback ?? null;
    state.tracks = reset
      ? response.tracks
      : [...state.tracks, ...response.tracks];
    state.libraryReady = true;
    if (
      state.serverVersion === null ||
      response.libraryVersion > state.serverVersion
    ) {
      state.serverVersion = response.libraryVersion;
    }
    renderTrackResults();
    hideError();
    updateRefreshControl();
    return response.libraryVersion;
  } catch (error) {
    if (sequence !== requestSequence || controller.signal.aborted) {
      return null;
    }
    showError(describe(error));
    if (reset) {
      state.tracks = [];
      state.trackTotal = 0;
      renderTrackResults();
      // An API failure is not the same thing as an empty result set.
      emptyState.hidden = true;
    }
    updateRefreshControl();
    return null;
  } finally {
    if (trackAbort === controller) trackAbort = null;
    if (sequence === requestSequence) {
      resultsLoading = false;
      updatePlayAllButton();
      trackList.removeAttribute('aria-busy');
      loadMoreButton.disabled = false;
      updateRefreshControl();
    }
  }
}

function renderTrackResults(): void {
  trackList.replaceChildren(...state.tracks.map(renderTrackResult));
  emptyState.hidden = state.tracks.length > 0;
  loadMoreButton.hidden =
    state.tracks.length === 0 || state.tracks.length >= state.trackTotal;
  updateSummary();
  renderActiveFilters();
}

function updateSummary(): void {
  if (state.searchMode === 'pins') {
    resultSummary.hidden = false;
    setSummary(
      state.q.trim()
        ? `Showing ${formatCount(state.pins.length)} of ${formatCount(state.pinTotal)} pins`
        : `Showing ${formatCount(state.pins.length)} pins`,
    );
    updatePlayAllButton();
    return;
  }

  if (state.searchMode === 'playlists') {
    if (state.selectedPlaylistId) {
      // The detail hero carries the shown/total track count instead.
      resultSummary.hidden = true;
    } else {
      resultSummary.hidden = false;
      setSummary(`Showing ${formatCount(state.playlists.length)} playlists`);
    }
    updatePlayAllButton();
    return;
  }

  resultSummary.hidden = false;
  if (state.searchMode === 'artists') {
    setSummary(
      `Showing ${formatCount(state.artists.length)} of ${formatCount(state.artistTotal)} artists`,
    );
    updatePlayAllButton();
    return;
  }
  if (state.searchMode === 'tracks') {
    setSummary(
      `Showing ${formatCount(state.tracks.length)} of ${formatCount(state.trackTotal)} tracks`,
    );
    return;
  }

  setSummary(
    `Showing ${formatCount(state.albums.length)} of ${formatCount(state.total)} albums`,
  );
  updatePlayAllButton();
}

/* ------------------------------------------------------------------ */
/* Playlists                                                           */
/* ------------------------------------------------------------------ */

function playlistCoverStyle(id: string): string {
  return `background: linear-gradient(135deg, ${coverAccent(id)}, ${coverAccent(`${id}~`)});`;
}

function playlistInitials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '♪';
  return words
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? '')
    .join('');
}

function playlistPlayButton(playlist: PlaylistSummary): HTMLButtonElement {
  const button = el(
    'button',
    {
      class: 'playlist-play',
      type: 'button',
      title: `Play ${playlist.name}`,
      'aria-label': `Play ${playlist.name}`,
    },
    playIcon(),
    el('span', { text: 'Play' }),
  );
  button.addEventListener('click', () => {
    player.keepQueueOpen();
    void playPlaylistFromCard(playlist, button);
  });
  return button;
}

function playlistCard(playlist: PlaylistSummary): HTMLElement {
  const open = el(
    'button',
    {
      class: 'playlist-open',
      type: 'button',
      'aria-label': `Open ${playlist.name}`,
    },
    el(
      'span',
      {
        class: 'playlist-cover',
        style: playlistCoverStyle(playlist.id),
        'aria-hidden': 'true',
      },
      playlistInitials(playlist.name),
    ),
    el(
      'span',
      { class: 'playlist-card-body' },
      el('span', { class: 'playlist-card-name', text: playlist.name }),
      el('span', {
        class: 'playlist-card-meta',
        text: playlist.library === 'personal' ? '🔒 Personal' : 'Shared',
      }),
    ),
  );
  open.addEventListener('click', () => openPlaylist(playlist));
  return el(
    'article',
    { class: 'playlist-card' },
    open,
    ...(playbackActionsAvailable()
      ? [playlistPlayButton(playlist)]
      : []),
  );
}

function playlistSection(
  title: string,
  playlists: readonly PlaylistSummary[],
  note = '',
): HTMLElement | null {
  if (playlists.length === 0) return null;
  return el(
    'section',
    { class: 'playlist-section' },
    el(
      'h2',
      { class: 'playlist-section-title' },
      title,
      ...(note ? [el('span', { text: note })] : []),
    ),
    el('div', { class: 'playlist-grid' }, ...playlists.map(playlistCard)),
  );
}

function renderPlaylists(): void {
  const pinnedIds = new Set(
    state.pinnedPlaylists.map((playlist) => playlist.id),
  );
  const personal = state.playlists.filter(
    (playlist) =>
      playlist.library === 'personal' && !pinnedIds.has(playlist.id),
  );
  const shared = state.playlists.filter(
    (playlist) =>
      playlist.library === 'shared' && !pinnedIds.has(playlist.id),
  );
  const sections = [
    state.session.authenticated
      ? playlistSection('Pinned', state.pinnedPlaylists, 'Only visible to you')
      : null,
    playlistSection('My playlists', personal, 'Only visible to you'),
    playlistSection('Shared playlists', shared, 'Visible to everyone'),
  ].filter((section): section is HTMLElement => section !== null);
  const guestNote = state.session.authenticated
    ? []
    : [
        (() => {
          const signIn = el('button', {
            class: 'link-button',
            type: 'button',
            text: 'Sign in',
          });
          signIn.addEventListener('click', () => openLoginDialog());
          return el(
            'p',
            { class: 'playlist-guest-note' },
            signIn,
            ' to see your personal playlists.',
          );
        })(),
      ];
  resultsHeader.hidden = false;
  playlistView.hidden = false;
  playlistView.replaceChildren(...guestNote, ...sections);
  emptyState.hidden = state.playlists.length > 0;
  emptyTitle.textContent = 'No playlists found';
  emptyText.textContent =
    'Sign in to see your personal playlists, or configure a DSM service account for shared playlists.';
  loadMoreButton.hidden = true;
  activeFilters.hidden = true;
  updateSummary();
  updatePlayAllButton();
}

function renderPlaylistSkeletons(count = SKELETON_COUNT): void {
  playlistView.hidden = false;
  emptyState.hidden = true;
  loadMoreButton.hidden = true;
  if (count === 0) {
    playlistView.replaceChildren();
    return;
  }
  playlistView.replaceChildren(
    el(
      'div',
      { class: 'playlist-grid', 'aria-hidden': 'true' },
      ...Array.from({ length: count }, () =>
        el(
          'div',
          { class: 'playlist-card skeleton-card' },
          el('div', {
            class: 'playlist-cover',
            style: 'background: var(--surface-2);',
          }),
          el(
            'div',
            { class: 'playlist-card-body skeleton-lines' },
            el('div', { class: 'skeleton-line skeleton-line-lg' }),
            el('div', { class: 'skeleton-line skeleton-line-sm' }),
          ),
        ),
      ),
    ),
  );
}

function playlistSignature(
  personal: readonly PlaylistSummary[],
  shared: readonly PlaylistSummary[],
  pinned: readonly PlaylistSummary[],
): string {
  const tuples = (items: readonly PlaylistSummary[]) =>
    items.map((playlist) => [
      playlist.id,
      playlist.name,
      playlist.library,
      playlist.type,
      playlist.query ?? '',
    ]);
  return JSON.stringify([
    tuples(personal),
    tuples(shared),
    tuples(pinned),
  ]);
}

async function loadPlaylists(
  options: { quiet?: boolean; refresh?: boolean } = {},
): Promise<number | null> {
  const quiet = options.quiet === true;
  if (quiet) {
    if (
      playlistAbort ||
      resultsLoading ||
      state.selectedPlaylistId
    ) {
      return null;
    }
  } else {
    playlistAbort?.abort();
  }
  const controller = new AbortController();
  playlistAbort = controller;
  if (!quiet) {
    resultsLoading = true;
    updatePlayAllButton();
    if (state.playlists.length === 0) renderPlaylistSkeletons();
    else renderPlaylists();
    setSummary('Loading playlists…');
  }

  try {
    const response = await api.playlists(options.refresh === true);
    if (controller.signal.aborted) return null;
    const nextPinned = response.pinned ?? [];
    const changed =
      playlistSignature(
        state.playlists.filter(
          (playlist) => playlist.library === 'personal',
        ),
        state.playlists.filter(
          (playlist) => playlist.library === 'shared',
        ),
        state.pinnedPlaylists,
      ) !== playlistSignature(response.personal, response.shared, nextPinned);
    state.playlists = [...response.personal, ...response.shared];
    state.pinnedPlaylists = nextPinned;
    playlistsLoadedAt = Date.now();
    if (!quiet && state.selectedPlaylistId) {
      const selected =
        state.playlists.find(
          (playlist) => playlist.id === state.selectedPlaylistId,
        ) ?? null;
      state.selectedPlaylist = selected;
      if (selected) {
        await loadPlaylistTracks(true);
        return null;
      }
      state.selectedPlaylistId = null;
      syncUrl();
    }
    if (!quiet || changed) {
      const scrollY = window.scrollY;
      renderPlaylists();
      if (quiet) window.scrollTo({ top: scrollY });
    }
    if (!quiet) hideError();
    return null;
  } catch (error) {
    if (!controller.signal.aborted) {
      if (quiet) {
        playlistsLoadedAt = Date.now();
        console.warn('[playlists] auto-refresh failed:', describe(error));
      } else {
        const hadSelectedPlaylist = state.selectedPlaylistId !== null;
        state.playlists = [];
        state.pinnedPlaylists = [];
        state.selectedPlaylist = null;
        state.selectedPlaylistId = null;
        if (hadSelectedPlaylist) syncUrl();
        renderPlaylists();
        showError(describe(error));
      }
    }
    return null;
  } finally {
    if (playlistAbort === controller) playlistAbort = null;
    if (!quiet) {
      resultsLoading = false;
      updatePlayAllButton();
    }
  }
}

function openPlaylist(playlist: PlaylistSummary): void {
  state.selectedPlaylist = playlist;
  state.selectedPlaylistId = playlist.id;
  state.playlistTracks = [];
  state.playlistTotal = 0;
  // The detail view has no results summary/tools, so drop the empty header.
  resultsHeader.hidden = true;
  playlistHistoryPushed = pushFilterState();
  void loadPlaylistTracks(true);
}

function closePlaylistDetail(): void {
  if (playlistHistoryPushed) {
    // Let popstate restore the list without adding another entry.
    playlistHistoryPushed = false;
    history.back();
    return;
  }
  state.selectedPlaylist = null;
  state.selectedPlaylistId = null;
  state.playlistTracks = [];
  state.playlistTotal = 0;
  // A direct /playlist/<key> load has no list entry behind it to go back to.
  if (isPlaylistPath(location.pathname)) syncUrl();
  else pushFilterState();
  renderPlaylists();
}

async function loadPlaylistTracks(
  reset: boolean,
): Promise<number | null> {
  const id = state.selectedPlaylistId;
  if (!id) return null;
  playlistAbort?.abort();
  const controller = new AbortController();
  playlistAbort = controller;
  resultsLoading = true;
  updatePlayAllButton();
  if (reset) {
    state.playlistTracks = [];
    state.playlistTotal = 0;
    resultSummary.hidden = true;
    renderPlaylistSkeletons(4);
    setSummary('Loading playlist…');
  } else {
    loadMoreButton.disabled = true;
    setSummary(`Loading more of ${formatCount(state.playlistTotal)}…`);
  }

  try {
    const response = await api.playlistTracks(
      id,
      reset ? 0 : state.playlistTracks.length,
      state.pageSize,
      controller.signal,
    );
    if (controller.signal.aborted) return null;
    state.selectedPlaylist = response.playlist;
    state.selectedPlaylistId = response.playlist.id;
    state.playlistTotal = response.total;
    state.playlistTracks = reset
      ? response.tracks
      : [...state.playlistTracks, ...response.tracks];
    renderPlaylistDetail();
    updateDocumentTitle();
    hideError();
    return null;
  } catch (error) {
    if (!controller.signal.aborted) {
      showError(describe(error));
      if (reset) {
        state.selectedPlaylist = null;
        state.selectedPlaylistId = null;
        state.playlistTracks = [];
        state.playlistTotal = 0;
        renderPlaylists();
        updateDocumentTitle();
      }
    }
    return null;
  } finally {
    if (playlistAbort === controller) playlistAbort = null;
    resultsLoading = false;
    updatePlayAllButton();
    loadMoreButton.disabled = false;
  }
}

function playlistTrackRow(
  playlist: PlaylistSummary,
  track: PlaylistTrack,
  index: number,
): HTMLElement {
  const canPlay =
    track.musicId !== null && playbackActionsAvailable();
  const titleRow = el(
    'span',
    { class: 'track-title-row' },
    el('span', { class: 'track-title' }, ...trackTitleNodes(track.title)),
    ...(track.playable ? [] : [unsupportedFormatBadge()]),
  );

  let play: HTMLButtonElement | null = null;
  if (canPlay && track.musicId !== null) {
    const musicId = track.musicId;
    play = el(
      'button',
      {
        class: 'track-play',
        type: 'button',
        title: trackPlayTitle(track.title),
        'aria-label': trackPlayTitle(track.title),
      },
      playIcon(),
    );
    play.addEventListener('click', (event) => {
      handlePlayLink(event, () => playPlaylist(playlist, index, musicId));
    });
  }

  const artistRow = el(
    'span',
    { class: 'track-sub' },
    ...artistNodes(track.artists, track.artist),
  );
  const composerRow = composerLine(track.composer, track.composers);
  const albumButton = el(
    'button',
    {
      class: 'track-row-album link-like',
      type: 'button',
      text: track.album,
      title: track.album,
      'aria-haspopup': 'dialog',
      'aria-label': `Open album ${track.album}`,
    },
  );
  albumButton.addEventListener('click', () => {
    void openAlbumDialogByKey(track.albumKey);
  });

  const tags = el('span', { class: 'track-tags' });
  for (const genre of track.genres) {
    tags.append(el('span', { class: 'chip chip-small', text: genre }));
  }
  for (const region of track.regions) {
    tags.append(
      el('span', { class: 'chip chip-small chip-region', text: region }),
    );
  }
  if (track.musicId === null) {
    tags.append(
      el('span', {
        class: 'chip chip-small',
        title: 'This file is not in the indexed library',
        text: 'Not indexed',
      }),
    );
  }
  const hasTags = tags.childElementCount > 0;

  return el(
    'li',
    {
      class: `track-row has-album${hasTags ? ' has-tags' : ''}`,
    },
    el('span', { class: 'track-number', text: String(index + 1) }),
    el(
      'span',
      { class: 'track-main' },
      titleRow,
      artistRow,
      ...(composerRow ? [composerRow] : []),
    ),
    albumButton,
    ...(hasTags ? [tags] : []),
    el(
      'span',
      { class: 'track-actions' },
      el('span', {
        class: 'track-duration',
        text: formatDuration(track.duration),
      }),
      ...(play ? [play] : []),
    ),
  );
}

function renderPlaylistDetail(): void {
  const playlist = state.selectedPlaylist;
  if (!playlist) {
    renderPlaylists();
    return;
  }
  resultsHeader.hidden = true;

  const back = el('button', {
    class: 'playlist-back',
    type: 'button',
    text: '← All playlists',
  });
  back.addEventListener('click', closePlaylistDetail);

  const actions: HTMLElement[] = [];
  if (playbackActionsAvailable() && state.playlistTotal > 0) {
    const play = el(
      'button',
      { class: 'play-all', type: 'button' },
      el('span', { 'aria-hidden': 'true', text: '▶' }),
      el('span', { text: 'Play' }),
    );
    play.addEventListener('click', () => {
      player.keepQueueOpen();
      void playPlaylist(playlist, 0);
    });
    actions.push(play);
  }

  if (playlist.library === 'shared') {
    actions.push(
      createShareButton({
        class: 'share-action',
        label: 'Share',
        title: `Share ${playlist.name}`,
        resolve: () => ({
          title: playlist.name,
          url: absoluteUrl(playlistPath(playlist.id)),
        }),
      }),
    );
  }

  let queryControl: HTMLElement | null = null;
  if (playlist.query) {
    queryControl = el(
      'button',
      {
        class: 'playlist-query',
        type: 'button',
        title: 'Search with this query',
      },
      el('span', { 'aria-hidden': 'true', text: '⌕' }),
      el('span', {
        class: 'playlist-query-text',
        text: playlist.query,
      }),
    );
    queryControl.addEventListener('click', () => {
      state.selectedPlaylist = null;
      state.selectedPlaylistId = null;
      state.q = playlist.query ?? '';
      searchInput.value = state.q;
      rememberSearchQuery(state.q);
      syncSelectionsFromQuery();
      setSearchMode('tracks');
    });
  }

  const hero = el(
    'div',
    { class: 'playlist-hero' },
    el(
      'span',
      {
        class: 'playlist-cover-large',
        style: playlistCoverStyle(playlist.id),
        'aria-hidden': 'true',
      },
      playlistInitials(playlist.name),
    ),
    el(
      'div',
      { class: 'playlist-main' },
      el('h2', { class: 'playlist-title', text: playlist.name }),
      el(
        'div',
        { class: 'playlist-badges' },
        el('span', {
          class: `playlist-badge${playlist.library === 'personal' ? ' personal' : ''}`,
          text:
            playlist.library === 'personal'
              ? '🔒 Personal playlist'
              : 'Shared playlist',
        }),
        el('span', {
          class: 'playlist-meta',
          text: `Showing ${formatCount(state.playlistTracks.length)} / ${formatCount(state.playlistTotal)} tracks${playlist.library === 'personal' ? ' · only visible to you' : ''}`,
        }),
      ),
      ...(queryControl ? [queryControl] : []),
      ...(actions.length > 0
        ? [el('div', { class: 'playlist-actions' }, ...actions)]
        : []),
    ),
  );

  const list = el('ol', { class: 'track-list' });
  state.playlistTracks.forEach((track, index) => {
    list.append(playlistTrackRow(playlist, track, index));
  });

  playlistView.hidden = false;
  playlistView.replaceChildren(
    back,
    hero,
    ...(state.playlistTracks.length > 0
      ? [list]
      : [
          el('p', {
            class: 'dialog-status',
            text: 'No tracks in this playlist.',
          }),
        ]),
  );
  emptyState.hidden = true;
  activeFilters.hidden = true;
  loadMoreButton.hidden =
    state.playlistTracks.length === 0 ||
    state.playlistTracks.length >= state.playlistTotal;
  loadMoreButton.textContent = 'Load more tracks';
  updateSummary();
  updatePlayAllButton();
}

async function playPlaylist(
  playlist: PlaylistSummary,
  startRowIndex: number,
  trackId?: number,
): Promise<void> {
  if (!state.playbackEnabled) return;
  if (!state.session.authenticated) {
    state.pendingPlayAction = () =>
      playPlaylist(playlist, startRowIndex, trackId);
    openLoginDialog();
    return;
  }
  const pageOffset = pageStartForIndex(startRowIndex);
  await startPagedQueue({
    descriptor: playlistQueueDescriptor(playlist.id),
    pageOffset,
    startIndex: startRowIndex - pageOffset,
    trackId,
    label: `playlist “${playlist.name}”`,
    emptyMessage: 'This playlist has no natively playable tracks.',
  });
}

async function playPlaylistFromCard(
  playlist: PlaylistSummary,
  button: HTMLButtonElement,
): Promise<void> {
  if (!state.playbackEnabled) return;
  if (!state.session.authenticated) {
    state.pendingPlayAction = () => {
      void playPlaylistFromCard(playlist, button);
    };
    openLoginDialog();
    return;
  }

  button.disabled = true;
  try {
    await startPagedQueue({
      descriptor: playlistQueueDescriptor(playlist.id),
      pageOffset: 0,
      startIndex: 0,
      label: `playlist “${playlist.name}”`,
      emptyMessage: 'This playlist has no natively playable tracks.',
    });
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Pins                                                                */
/* ------------------------------------------------------------------ */

function renderPinSkeletons(count = SKELETON_COUNT): void {
  pinsView.hidden = false;
  emptyState.hidden = true;
  loadMoreButton.hidden = true;
  if (count === 0) {
    pinsView.replaceChildren();
    return;
  }
  pinsView.replaceChildren(
    el(
      'div',
      { class: 'album-grid', 'aria-hidden': 'true' },
      ...Array.from({ length: count }, () =>
        el(
          'div',
          { class: 'album-card skeleton-card' },
          el('div', { class: 'skeleton-cover' }),
          el(
            'div',
            { class: 'skeleton-lines' },
            el('div', { class: 'skeleton-line skeleton-line-lg' }),
            el('div', { class: 'skeleton-line skeleton-line-sm' }),
            el('div', { class: 'skeleton-line' }),
          ),
        ),
      ),
    ),
  );
}

/** Quote a bare keyword list so parentheses do not turn it into AND terms. */
function preserveImplicitPhrase(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) return '';
  const parsed = parseSearchQueryDetailed(trimmed);
  const tokens = parsed.implicitPhrase;
  if (!tokens || tokens.length < 2) return trimmed;
  const phrase = tokens
    .join(' ')
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"');
  return `"${phrase}"`;
}

/** Add a pin's query to the current search instead of replacing it. */
function queryWithCurrentSearch(query: string): string {
  const current = preserveImplicitPhrase(state.q);
  const term = preserveImplicitPhrase(query);
  if (!current) return term;
  if (!term) return current;
  return `(${current}) AND (${term})`;
}

function searchFromPin(query: string): void {
  const value = queryWithCurrentSearch(query);
  if (!value) return;
  state.q = value;
  searchInput.value = value;
  rememberSearchQuery(value);
  syncSelectionsFromQuery();
  setSearchMode('albums');
}

async function playPinQuery(
  pin: PinItem,
  button: HTMLButtonElement,
): Promise<void> {
  if (!state.playbackEnabled || !pin.query) return;
  if (!state.session.authenticated) {
    state.pendingPlayAction = () => {
      void playPinQuery(pin, button);
    };
    openLoginDialog();
    return;
  }

  button.disabled = true;
  try {
    const descriptor = {
      mode: 'albums' as const,
      q: queryWithCurrentSearch(pin.query),
      sort: state.sort,
      order: state.order,
      seed: state.seed,
    };
    const response = await api.playbackTracks({
      ...descriptor,
      offset: 0,
      limit: state.pageSize,
    });
    const tracks = response.tracks.map(playerTrackFromSummary);
    if (tracks.length === 0) {
      showError('No tracks were found for this pin.');
      return;
    }
    const source = createQueueSource(descriptor, {
      requested: state.pageSize,
      received: tracks.length,
      total: response.total,
      libraryVersion: response.libraryVersion,
    });
    cancelPendingPlayAll();
    player.playAll(source, tracks, 0, `pin “${pin.name}”`);
  } catch (error) {
    showError(describe(error));
  } finally {
    button.disabled = false;
  }
}

function queryPinCard(pin: PinItem): HTMLElement {
  const label =
    pin.type === 'artist'
      ? 'Artist'
      : pin.type === 'genre'
        ? 'Genre'
        : 'Album';
  const open = (): void => {
    if (pin.query) searchFromPin(pin.query);
  };

  const cover = el('span', { class: 'cover' });
  cover.style.setProperty('--cover-hue', String(hashString(pin.id) % 360));
  cover.append(
    el('span', { class: 'cover-initials', text: playlistInitials(pin.name) }),
  );
  const coverButton = el(
    'button',
    {
      class: 'album-open',
      type: 'button',
      'aria-label': `Search for ${pin.name}`,
    },
    cover,
  );
  coverButton.addEventListener('click', open);

  const title = el('button', {
    class: 'album-title link-like',
    type: 'button',
    text: pin.name,
    'aria-label': `Search for ${pin.name}`,
  });
  title.addEventListener('click', open);

  const tags = el('div', { class: 'album-genres tag-list' });
  if (playbackActionsAvailable()) {
    const play = el(
      'button',
      {
        class: 'chip album-play',
        type: 'button',
        title: `Play ${pin.name}`,
        'aria-label': `Play ${pin.name}`,
      },
      playIcon(),
      el('span', { text: 'Play' }),
    );
    play.addEventListener('click', () => {
      void playPinQuery(pin, play);
    });
    tags.append(play);
  }
  const typePill = el('button', {
    class: 'chip chip-small pin-type',
    type: 'button',
    text: label,
    title: pin.query ? `Search for ${pin.name}` : label,
    'aria-label': pin.query ? `Search for ${pin.name}` : label,
  });
  typePill.addEventListener('click', open);
  tags.append(typePill);

  return el(
    'article',
    { class: 'album-card pin-card' },
    coverButton,
    el('div', { class: 'album-info' }, title),
    tags,
  );
}

function pinCard(pin: PinItem): HTMLElement {
  if (pin.type === 'album' && pin.album) {
    const card = renderAlbumCard(pin.album);
    card.classList.add('pin-card');
    return card;
  }
  return queryPinCard(pin);
}

function renderPins(): void {
  pinsView.hidden = false;
  const filtered = state.q.trim().length > 0;
  const noMatches = filtered && state.pinTotal > 0;
  emptyState.hidden = state.pins.length > 0;
  emptyTitle.textContent = noMatches
    ? 'No pins match this search'
    : 'No pins found';
  emptyText.textContent = noMatches
    ? 'Try a different search or clear the filters.'
    : 'Pin albums, artists, or genres in Synology AudioStation to see them here.';
  if (state.pins.length > 0) {
    pinsView.replaceChildren(
      el(
        'div',
        { class: 'album-grid pins-grid' },
        ...state.pins.map(pinCard),
      ),
    );
  } else {
    pinsView.replaceChildren();
  }
  loadMoreButton.hidden = true;
  renderActiveFilters();
  updateSummary();
  updatePlayAllButton();
}

async function loadPins(
  options: { quiet?: boolean; refresh?: boolean } = {},
): Promise<number | null> {
  if (!state.session.authenticated) return null;
  const quiet = options.quiet === true;
  if (quiet) {
    if (pinAbort || resultsLoading) return null;
  } else {
    pinAbort?.abort();
  }
  const controller = new AbortController();
  pinAbort = controller;
  if (!quiet) {
    resultsLoading = true;
    updatePlayAllButton();
    state.pins = [];
    state.fallback = null;
    renderPinSkeletons();
    setSummary('Loading pins…');
  }

  const query = state.q;
  try {
    const response = await api.pins(options.refresh === true, query);
    if (controller.signal.aborted || state.q !== query) return null;
    const fallback = response.fallback ?? null;
    const changed =
      state.pinTotal !== response.allTotal ||
      state.fallback !== fallback ||
      JSON.stringify(state.pins) !== JSON.stringify(response.pins);
    state.pins = response.pins;
    state.fallback = fallback;
    state.pinTotal = response.allTotal ?? response.pins.length;
    pinsLoadedAt = Date.now();
    if (!quiet || changed) {
      const scrollY = window.scrollY;
      renderPins();
      if (quiet) window.scrollTo({ top: scrollY });
    }
    if (!quiet) hideError();
    return null;
  } catch (error) {
    if (!controller.signal.aborted) {
      if (quiet) {
        pinsLoadedAt = Date.now();
        console.warn('[pins] auto-refresh failed:', describe(error));
      } else {
        state.pins = [];
        state.pinTotal = 0;
        renderPins();
        showError(describe(error));
      }
    }
    return null;
  } finally {
    if (pinAbort === controller) pinAbort = null;
    if (!quiet) {
      resultsLoading = false;
      updatePlayAllButton();
    }
  }
}

function albumMeta(album: AlbumSummary): string {
  const parts: string[] = [];
  if (album.year) parts.push(String(album.year));
  parts.push(
    `${formatCount(album.trackCount)} ${album.trackCount === 1 ? 'track' : 'tracks'}`,
  );
  if (album.duration > 0) parts.push(formatTotalDuration(album.duration));
  return parts.join(' · ');
}

function createSearchButton(
  value: string,
  className: string,
  label = value,
  query = value,
): HTMLButtonElement {
  const button = el('button', {
    class: className,
    type: 'button',
    text: label,
    title: `Search for ${value}`,
    'aria-label': `Search for ${value}`,
  });
  button.addEventListener('click', () => navigateToSearch(query));
  return button;
}

/**
 * Track title split into clickable parts around ` = `, ` / `, and `: `.
 * Separators stay as plain text so the visible title is unchanged.
 */
function trackTitleNodes(title: string): Array<Node | string> {
  return trackTitleParts(title).map((part) => {
    if (part.kind === 'text') return part.text;
    const button = el('button', {
      class: 'track-title-link',
      type: 'button',
      text: part.text,
      title: `Search tracks for ${part.name}`,
      'aria-label': `Search tracks for ${part.name}`,
    });
    button.addEventListener('click', () =>
      navigateToSearch(part.query),
    );
    return button;
  });
}

function composerQueryFor(name: string): string {
  return `composer:"${name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/** Composer line shared by album, track, and playlist track rows. */
function composerLine(
  composer: string | null | undefined,
  composers: readonly string[],
): HTMLElement | null {
  const text = composer?.trim();
  if (!text) return null;
  const segments = artistSegments(text, composers);
  const nodes: Array<Node | string> = segments
    ? segments.map((segment) =>
        segment.name
          ? createSearchButton(
              segment.name,
              'composer-link link-inline',
              segment.text,
              composerQueryFor(segment.name),
            )
          : segment.text,
      )
    : [
        createSearchButton(
          text,
          'composer-link link-inline',
          text,
          composerQueryFor(text),
        ),
      ];
  return el(
    'span',
    { class: 'track-sub track-composer' },
    el('span', { class: 'track-role', text: 'Composer' }),
    ' ',
    el('span', { class: 'track-composer-name', title: text }, ...nodes),
  );
}

/** Shared play triangle; every play button should use this primitive. */
function playIcon(): HTMLElement {
  return el('span', { class: 'play-icon', 'aria-hidden': 'true' });
}

function reportShareOutcome(outcome: ShareOutcome): void {
  if (outcome === 'copied') showToast('Link copied to clipboard');
  else if (outcome === 'failed') showToast('Could not copy the link');
}

interface ShareButtonOptions {
  class: string;
  label: string;
  title: string;
  iconOnly?: boolean;
  resolve: () => { title: string; url: string };
}

/** Build a button that shares a resolved payload, with a copy fallback. */
function createShareButton(options: ShareButtonOptions): HTMLButtonElement {
  const button = el(
    'button',
    {
      class: options.class,
      type: 'button',
      title: options.title,
      'aria-label': options.title,
    },
    shareIcon(),
  );
  if (!options.iconOnly) button.append(el('span', { text: options.label }));
  button.addEventListener('click', () => {
    void shareLink(options.resolve()).then(reportShareOutcome);
  });
  return button;
}

function artistNodes(
  artists: string[],
  original: string | null | undefined,
): Array<Node | string> {
  const segments = artistSegments(original, artists);
  if (segments) {
    return segments.map((segment) =>
      segment.name
        ? createSearchButton(
            segment.name,
            'artist-link link-inline',
            segment.text,
            artistTermFor(segment.name),
          )
        : segment.text,
    );
  }

  // Fallback for malformed or missing original text: keep the old joined form.
  const names = artists.length > 0 ? artists : original ? [original] : [];
  const nodes: Array<Node | string> = [];
  names.forEach((name, index) => {
    if (index > 0) {
      nodes.push(
        el('span', {
          class: 'artist-sep',
          'aria-hidden': 'true',
          text: ' · ',
        }),
      );
    }
    nodes.push(
      createSearchButton(
        name,
        'artist-link link-inline',
        name,
        artistTermFor(name),
      ),
    );
  });
  return nodes;
}

/**
 * Close the album dialog as part of another navigation. The new search/filter
 * state becomes the next history entry, while the album entry stays behind it
 * so Back can reopen the dialog.
 */
function closeDialogWithoutHistory(): void {
  if (!dialog.open) return;
  currentAlbum = null;
  updateDocumentTitle();
  suppressDialogCloseHistory = true;
  dialog.close();
}

/** Dismiss the album dialog from a UI gesture and restore the page title. */
function dismissAlbumDialog(): void {
  if (!dialog.open) return;
  currentAlbum = null;
  updateDocumentTitle();
  dialog.close();
}

/** Refresh closes the dialog too, but should not traverse history. */
function closeDialogForReload(): void {
  if (!dialog.open) return;
  closeDialogWithoutHistory();
  syncUrl({ album: null });
}

function navigateToSearch(value: string): void {
  const query = value.trim();
  if (!query) return;

  rememberSearchQuery(query);
  state.q = query;
  syncSelectionsFromQuery();
  searchInput.value = query;
  closeDialogWithoutHistory();
  if (state.searchMode === 'playlists') {
    setSearchMode('albums');
    return;
  }
  pushFilterState();
  renderFacets();
  renderRegions();
  renderSeries();
  renderActiveFilters();
  renderSearchTrigger();
  window.scrollTo({ top: 0 });
  void loadResults(true);
}

/** Return to the default albums listing without reloading the page. */
function resetToHome(): void {
  closeDialogWithoutHistory();
  if (searchDialog.open) closeSearchDialog();
  closeSortPanel();

  albumAbort?.abort();
  trackAbort?.abort();
  artistAbort?.abort();
  playlistAbort?.abort();
  pinAbort?.abort();
  playlistHistoryPushed = false;

  state.q = '';
  state.sort = 'added';
  state.order = 'desc';
  state.seed = 0;
  state.searchMode = 'albums';
  state.albumView = 'grid';
  saveAlbumView('grid');
  state.selectedPlaylistId = null;
  state.selectedPlaylist = null;
  state.playlistTracks = [];
  state.playlistTotal = 0;
  state.pins = [];
  state.pinTotal = 0;
  state.artists = [];
  state.artistTotal = 0;

  searchInput.value = '';
  syncSelectionsFromQuery();
  updateSortControl();
  renderViewSwitch();
  renderSearchMode();
  renderFacets();
  renderRegions();
  renderSeries();
  setAllFacetsCollapsed(true);
  renderActiveFilters();
  renderSearchTrigger();
  pushFilterState();
  window.scrollTo({ top: 0 });
  void loadResults(true);
}

function clearSerie(): void {
  if (state.selectedSeries.length === 0) return;
  state.selectedSeries = [];
  applyFacetSelection();
}

function activateGenre(name: string): void {
  const key = genreKey(name);
  const changed = !state.selectedGenres.some(
    (value) => genreKey(value) === key,
  );
  closeDialogWithoutHistory();
  setGenreSelected(name, true);
  if (!changed) pushFilterState();
  window.scrollTo({ top: 0 });
}

function activateRegion(name: string): void {
  const key = regionKey(name);
  const changed = !state.selectedRegions.some(
    (value) => regionKey(value) === key,
  );
  closeDialogWithoutHistory();
  setRegionSelected(name, true);
  if (!changed) pushFilterState();
  window.scrollTo({ top: 0 });
}

function activateSerie(name: string): void {
  const key = serieKey(name);
  const changed = !state.selectedSeries.some(
    (value) => serieKey(value) === key,
  );
  closeDialogWithoutHistory();
  setSerieSelected(name, true);
  if (!changed) pushFilterState();
  window.scrollTo({ top: 0 });
}

function renderAlbumCard(album: AlbumSummary): HTMLElement {
  const coverButton = el(
    'button',
    {
      class: 'album-open',
      type: 'button',
      'aria-haspopup': 'dialog',
      'aria-label': `Open ${album.album} by ${album.artist}`,
    },
    createCover(album),
  );
  coverButton.addEventListener('click', () => void openAlbum(album));
  const albumButton = el(
    'button',
    {
      class: 'album-title link-like',
      type: 'button',
      text: album.album,
      'aria-haspopup': 'dialog',
      'aria-label': `Open ${album.album} by ${album.artist}`,
    }
  );
  albumButton.addEventListener('click', () => void openAlbum(album));

  const info = el(
    'div',
    { class: 'album-info' },
    albumButton,
    el(
      'span',
      { class: 'album-artist', title: album.artist },
      ...artistNodes(album.artists, album.artist),
    ),
    el('span', { class: 'album-meta', text: albumMeta(album) }),
    el('span', {
      class: 'album-added',
      text: album.latest ? `Added ${formatDate(album.latest)}` : 'Added date unknown',
    }),
  );

  const tags = el('div', { class: 'album-genres tag-list' });

  if (playbackActionsAvailable()) {
    const playLink = el(
      'a',
      {
        class: 'chip album-play',
        href: `/play/${encodeURIComponent(album.key)}`,
        target: '_blank',
        rel: 'noopener',
        title: playLinkTitle(album.album),
        'aria-label': playLinkTitle(album.album),
      },
      playIcon(),
      el('span', { text: playLinkLabel() }),
    );
    playLink.addEventListener('click', (event) => {
      handlePlayLink(event, () => playAlbumNatively(album));
    });
    tags.append(playLink);
  }

  appendTagChips(
    tags,
    album.genres,
    album.regions,
    { genres: 3, regions: 2 },
    (album.series ?? []).map(createSerieChip),
  );

  return el(
    'article',
    { class: 'album-card' },
    coverButton,
    info,
    tags,
  );
}

/* ------------------------------------------------------------------ */
/* Tracks                                                              */
/* ------------------------------------------------------------------ */

function createGenreChip(name: string): HTMLElement {
  const key = genreKey(name);
  const selected = selectedGenreKeys().has(key);
  const chip = el(
    'button',
    {
      class: `chip chip-small${selected ? ' is-active' : ''}`,
      type: 'button',
      title: `Filter by ${name}`,
      'aria-pressed': selected ? 'true' : 'false',
    },
    el('span', { text: name }),
  );
  chip.addEventListener('click', () => activateGenre(name));
  return chip;
}

/** Series/label chip shared by album cards, track rows, and the dialog. */
function createSerieChip(name: string): HTMLElement {
  const selected = selectedSeriesKeys().has(serieKey(name));
  const chip = el(
    'button',
    {
      class: `chip chip-small chip-serie${selected ? ' is-active' : ''}`,
      type: 'button',
      title: `Filter by series: ${name}`,
      'aria-pressed': selected ? 'true' : 'false',
    },
    el('span', { text: name }),
  );
  chip.addEventListener('click', () => activateSerie(name));
  return chip;
}

function createRegionChip(name: string): HTMLElement {
  const key = regionKey(name);
  const selected = selectedRegionKeys().has(key);
  const chip = el(
    'button',
    {
      class: `chip chip-small chip-region${selected ? ' is-active' : ''}`,
      type: 'button',
      title: `Filter by region: ${name}`,
      'aria-pressed': selected ? 'true' : 'false',
    },
    el('span', { text: name }),
  );
  chip.addEventListener('click', () => activateRegion(name));
  return chip;
}

interface TagLimits {
  genres: number;
  regions: number;
}

/**
 * Append genre and region chips to a container, hiding the overflow behind a
 * +N button. The container needs the `tag-list` class so the `chip-extra`
 * chips can be revealed by toggling `is-expanded`. Extra chips, such as
 * series names, are appended after the tags but before the +N control.
 */
function appendTagChips(
  container: HTMLElement,
  genres: readonly string[],
  regions: readonly string[],
  limits: TagLimits,
  extra: readonly HTMLElement[] = [],
): void {
  let hidden = 0;
  const append = (chip: HTMLElement, visible: boolean): void => {
    if (!visible) {
      chip.classList.add('chip-extra');
      hidden += 1;
    }
    container.append(chip);
  };

  genres.forEach((name, index) => {
    append(createGenreChip(name), index < limits.genres);
  });
  regions.forEach((name, index) => {
    append(createRegionChip(name), index < limits.regions);
  });
  container.append(...extra);

  if (hidden === 0) return;

  const hiddenNames = [
    ...genres.slice(limits.genres),
    ...regions.slice(limits.regions),
  ];
  const more = el('button', {
    class: 'chip chip-more',
    type: 'button',
    'aria-expanded': 'false',
    'aria-label': `Show ${hidden} more tags`,
    title: hiddenNames.join(', '),
    text: `+${hidden} more`,
  });
  more.addEventListener('click', () => {
    const expanded = container.classList.toggle('is-expanded');
    more.setAttribute('aria-expanded', String(expanded));
    more.setAttribute(
      'aria-label',
      expanded ? 'Show fewer tags' : `Show ${hidden} more tags`,
    );
    more.textContent = expanded ? 'Show less' : `+${hidden} more`;
  });
  container.append(more);
}

/** Open the album addressed by a shared /album/<key> URL. */
async function openAlbumByKey(key: string): Promise<void> {
  try {
    const album = await api.album(key);
    // The user may have navigated away while the summary was loading.
    const entity = parseAppPath(location.pathname);
    if (entity.kind !== 'album' || entity.key !== key) return;
    await openAlbum(album, { recordHistory: false });
  } catch (error) {
    const entity = parseAppPath(location.pathname);
    if (entity.kind !== 'album' || entity.key !== key) return;
    showError(describe(error));
    syncUrl({ album: null });
  }
}

/** Open the album named by a direct URL once the library is ready. */
function restorePendingAlbum(): void {
  const key = pendingAlbumKey;
  if (key === null || !state.libraryReady) return;
  pendingAlbumKey = null;
  const fromHistory = albumFromHistoryState();
  if (fromHistory?.key === key) {
    void openAlbum(fromHistory, { recordHistory: false });
    return;
  }
  void openAlbumByKey(key);
}

/** Open the album dialog for an album key with no track-list filter. */
async function openAlbumDialogByKey(albumKey: string): Promise<void> {
  try {
    const album = await api.album(albumKey);
    await openAlbum(album, { query: '' });
  } catch (error) {
    showError(describe(error));
  }
}

/** Open the album dialog for a track result with no track-list filter. */
async function openAlbumFromTrack(track: TrackSummary): Promise<void> {
  await openAlbumDialogByKey(track.albumKey);
}

function renderTrackResult(track: TrackSummary, index: number): HTMLElement {
  const openLabel = `Open ${track.album} by ${track.albumArtist}`;

  const coverButton = el(
    'button',
    {
      class: 'track-result-cover',
      type: 'button',
      'aria-haspopup': 'dialog',
      'aria-label': openLabel,
    },
    createCover({ key: track.albumKey, album: track.album }),
  );
  coverButton.addEventListener('click', () => void openAlbumFromTrack(track));

  const titleContent = el(
    'span',
    { class: 'track-result-title' },
    ...trackTitleNodes(track.title),
  );

  const albumButton = el('button', {
    class: 'track-result-album link-like',
    type: 'button',
    text: track.album,
    title: track.album,
    'aria-haspopup': 'dialog',
    'aria-label': openLabel,
  });
  albumButton.addEventListener('click', () => void openAlbumFromTrack(track));

  const titleLine = el(
    'span',
    { class: 'track-result-title-line' },
    titleContent,
    ...(track.playable ? [] : [unsupportedFormatBadge()]),
  );

  const tags = el('div', { class: 'track-result-tags tag-list' });
  appendTagChips(
    tags,
    track.genres,
    track.regions,
    { genres: 2, regions: 2 },
    (track.series ?? []).map(createSerieChip),
  );
  const composerRow = composerLine(track.composer, track.composers);

  const play = playbackActionsAvailable()
    ? el(
        'a',
        {
          class: 'track-play',
          href: `/play/track/${track.id}`,
          target: '_blank',
          rel: 'noopener',
          title: trackPlayTitle(track.title),
          'aria-label': trackPlayTitle(track.title),
        },
        playIcon(),
      )
    : null;
  play?.addEventListener('click', (event) => {
    const descriptor: QueueSourceDescriptor = {
      mode: 'tracks',
      q: state.q,
      sort: state.sort,
      order: state.order,
      seed: state.seed,
    };
    const label = state.q.trim() ? 'all matching tracks' : 'all tracks';
    const pageOffset = pageStartForIndex(index);
    handlePlayLink(event, () =>
      startPagedQueue({
        descriptor,
        pageOffset,
        startIndex: index - pageOffset,
        trackId: track.id,
        label,
        emptyMessage: 'No tracks were found for this search.',
      }),
    );
  });

  return el(
    'li',
    { class: 'track-result' },
    coverButton,
    el(
      'div',
      { class: 'track-result-main' },
      titleLine,
      el(
        'span',
        { class: 'track-result-artist' },
        ...artistNodes(track.artists, track.artist),
      ),
      ...(composerRow ? [composerRow] : []),
    ),
    albumButton,
    tags,
    el(
      'div',
      { class: 'track-result-actions' },
      el('span', {
        class: 'track-result-duration',
        text: formatDuration(track.duration),
      }),
      ...(play ? [play] : []),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Genre facets                                                        */
/* ------------------------------------------------------------------ */

function visibleFacetItems(
  facets: GenreFacet[],
  selected: Set<string>,
  query: string,
  expanded: boolean,
  normalize: (value: string) => string = (value) => value.toLowerCase(),
): GenreFacet[] {
  const needle = normalize(query);
  if (needle) {
    return facets.filter((facet) =>
      normalize(facet.name).includes(needle),
    );
  }
  if (expanded) return [...facets];

  const preview = facets.slice(0, FACET_PREVIEW);
  const shown = new Set(preview.map((facet) => facet.key));
  const selectedExtras = facets.filter(
    (facet) => selected.has(facet.key) && !shown.has(facet.key),
  );
  return [...preview, ...selectedExtras];
}

/** Facet count for the active result mode: albums or tracks. */
function facetCount(facet: GenreFacet): number {
  return state.searchMode === 'tracks'
    ? facet.trackCount
    : facet.albumCount;
}

function facetCountTitle(): string | undefined {
  return state.searchMode === 'tracks'
    ? 'Count of matching tracks'
    : undefined;
}

/**
 * Facets with a non-zero count in the active mode. A selected facet stays
 * visible at zero so its filter chip can still be cleared.
 */
function activeFacetItems(
  items: GenreFacet[],
  selected: Set<string>,
): GenreFacet[] {
  return items.filter(
    (facet) => selected.has(facet.key) || facetCount(facet) > 0,
  );
}

function buildFacetRows(
  items: GenreFacet[],
  selected: Set<string>,
  keyAttribute: 'data-genre-key' | 'data-region-key',
): HTMLElement[] {
  return [...items]
    .sort(
      (a, b) =>
        Number(selected.has(b.key)) - Number(selected.has(a.key)) ||
        facetCount(b) - facetCount(a) ||
        a.name.localeCompare(b.name),
    )
    .map((facet) => {
      const attrs: Record<string, string> = {
        type: 'checkbox',
        value: facet.key,
      };
      attrs[keyAttribute] = facet.key;
      const input = el('input', attrs);
      input.checked = selected.has(facet.key);
      return el(
        'label',
        { class: 'facet-row' },
        input,
        el('span', {
          class: 'facet-name',
          title: facet.name,
          text: facet.name,
        }),
        el('span', {
          class: 'facet-count',
          text: formatCount(facetCount(facet)),
          title: facetCountTitle(),
        }),
      );
    });
}

function updateFacetChrome(): void {
  clearGenresButton.hidden = state.selectedGenres.length === 0;
  const hasQuery = state.genreQuery.trim().length > 0;
  const count = activeFacetItems(
    state.facets,
    selectedGenreKeys(),
  ).length;
  const canToggle = count > FACET_PREVIEW && !hasQuery;
  toggleAllButton.hidden = !canToggle;
  if (canToggle) {
    toggleAllButton.textContent = state.genreExpanded
      ? 'Show fewer genres'
      : `Show all ${formatCount(count)} genres`;
  }
}

function updateRegionChrome(): void {
  clearRegionsButton.hidden = state.selectedRegions.length === 0;
  const hasQuery = state.regionQuery.trim().length > 0;
  const count = activeFacetItems(
    state.regionFacets,
    selectedRegionKeys(),
  ).length;
  const canToggle = count > FACET_PREVIEW && !hasQuery;
  toggleAllRegionsButton.hidden = !canToggle;
  if (canToggle) {
    toggleAllRegionsButton.textContent = state.regionExpanded
      ? 'Show fewer regions'
      : `Show all ${formatCount(count)} regions`;
  }
}

function updateSerieChrome(): void {
  clearSerieButton.hidden = state.selectedSeries.length === 0;
  const hasQuery = state.serieQuery.trim().length > 0;
  const count = activeFacetItems(
    state.seriesFacets,
    selectedSeriesKeys(),
  ).length;
  const canToggle = count > FACET_PREVIEW && !hasQuery;
  toggleAllSeriesButton.hidden = !canToggle;
  if (canToggle) {
    toggleAllSeriesButton.textContent = state.serieExpanded
      ? 'Show fewer series'
      : `Show all ${formatCount(count)} series`;
  }
}

function renderSeries(): void {
  const selected = selectedSeriesKeys();
  const query = state.serieQuery.trim();
  const available = activeFacetItems(state.seriesFacets, selected).sort(
    (a, b) =>
      facetCount(b) - facetCount(a) || a.name.localeCompare(b.name),
  );
  serieSearch.hidden = available.length <= 12;

  const items = visibleFacetItems(
    available,
    selected,
    query,
    state.serieExpanded,
    serieKey,
  );
  const rows: HTMLElement[] = items.map((facet) => {
    const input = el('input', {
      type: 'checkbox',
      value: facet.key,
      'data-serie-key': facet.key,
    });
    input.checked = selected.has(facet.key);
    return el(
      'label',
      { class: 'facet-row' },
      input,
      el('span', {
        class: 'facet-name',
        title: facet.name,
        text: facet.name,
      }),
      el('span', {
        class: 'facet-count',
        text: formatCount(facetCount(facet)),
        title: facetCountTitle(),
      }),
    );
  });

  if (rows.length === 0) {
    rows.push(
      el('p', {
        class: 'facet-empty',
        text: `No series match “${state.serieQuery.trim()}”.`,
      }),
    );
  }

  serieList.replaceChildren(...rows);
  serieList.classList.toggle('is-expanded', state.serieExpanded);
  updateSerieChrome();
}

function renderFacets(): void {
  const selected = selectedGenreKeys();
  const query = state.genreQuery.trim();
  const available = activeFacetItems(state.facets, selected);
  genreSearch.hidden = available.length <= 12;

  const rows = buildFacetRows(
    visibleFacetItems(
      available,
      selected,
      query,
      state.genreExpanded,
    ),
    selected,
    'data-genre-key',
  );

  if (rows.length === 0) {
    rows.push(
      el('p', {
        class: 'facet-empty',
        text: `No genres match “${state.genreQuery.trim()}”.`,
      }),
    );
  }

  genreList.replaceChildren(...rows);
  genreList.classList.toggle('is-expanded', state.genreExpanded);
  updateFacetChrome();
}

function renderRegions(): void {
  const selected = selectedRegionKeys();
  const query = state.regionQuery.trim();
  const available = activeFacetItems(state.regionFacets, selected);
  regionSearch.hidden = available.length <= 12;

  const rows = buildFacetRows(
    visibleFacetItems(
      available,
      selected,
      query,
      state.regionExpanded,
      regionKey,
    ),
    selected,
    'data-region-key',
  );

  if (rows.length === 0) {
    rows.push(
      el('p', {
        class: 'facet-empty',
        text: `No regions match “${state.regionQuery.trim()}”.`,
      }),
    );
  }

  regionList.replaceChildren(...rows);
  regionList.classList.toggle('is-expanded', state.regionExpanded);
  updateRegionChrome();
}

function setGenreSelected(name: string, selected: boolean): void {
  const key = genreKey(name);
  const next = state.selectedGenres.filter(
    (value) => genreKey(value) !== key,
  );
  if (selected) next.push(name);
  state.selectedGenres = next;
  applyFacetSelection();
}

function setRegionSelected(name: string, selected: boolean): void {
  const key = regionKey(name);
  const next = state.selectedRegions.filter(
    (value) => regionKey(value) !== key,
  );
  if (selected) next.push(name);
  state.selectedRegions = next;
  applyFacetSelection();
}

function setSerieSelected(name: string, selected: boolean): void {
  const key = serieKey(name);
  const next = state.selectedSeries.filter(
    (value) => serieKey(value) !== key,
  );
  if (selected) next.push(name);
  state.selectedSeries = next;
  applyFacetSelection();
}

function clearFilters(): void {
  state.selectedGenres = [];
  state.genreMode = 'any';
  state.selectedRegions = [];
  state.regionMode = 'any';
  state.selectedSeries = [];
  state.q = '';
  searchInput.value = '';
  renderModeControls();
  pushFilterState();
  renderFacets();
  renderRegions();
  renderSeries();
  renderActiveFilters();
  renderSearchTrigger();
  void loadResults(true);
}

function renderActiveFilters(): void {
  const chips: HTMLElement[] = [];
  const clauses = splitTopLevelAnd(state.q);

  clauses.forEach((clause, index) => {
    const label = simplifyQueryClause(clause);
    const isRegion = /\bregion:/i.test(clause);
    chips.push(
      el(
        'button',
        {
          class: `chip is-active${isRegion ? ' chip-region' : ''}`,
          type: 'button',
          'data-remove-clause': String(index),
          'aria-label': `Remove ${label}`,
          title: `Remove ${label}`,
        },
        el('span', { text: label }),
        el('span', { class: 'chip-x', 'aria-hidden': 'true', text: '×' }),
      ),
    );
  });

  if (chips.length > 0) {
    chips.push(
      el('button', {
        class: 'clear-all',
        type: 'button',
        'data-clear-filters': 'true',
        text: 'Clear all',
      }),
    );
  }

  activeFilters.replaceChildren(...chips);
  activeFilters.hidden = chips.length === 0;
  updateSearchShareControl();
}

/* ------------------------------------------------------------------ */
/* Album dialog                                                        */
/* ------------------------------------------------------------------ */

async function openAlbum(
  album: AlbumSummary,
  options: { recordHistory?: boolean; query?: string } = {},
): Promise<void> {
  currentAlbum = album;
  updateDocumentTitle();
  if (options.recordHistory !== false) {
    syncUrl({ push: true, album });
  }

  const sequence = ++dialogSequence;
  // In Tracks mode the top search filters track rows, not the album's track
  // list, so the dialog opens unfiltered. This also covers reopening a dialog
  // from history after a reload.
  const query =
    options.query ?? (state.searchMode === 'tracks' ? '' : state.q.trim());
  const cacheKey = `${album.key}\u0000${query}`;
  state.dialogShowAllTracks = query.length === 0;

  const cached = trackCache.get(cacheKey);
  let currentTracks: TracksResponse | null = cached ?? null;
  let loading = !cached;
  let currentError: string | undefined;
  let albumPdfs: AlbumPdf[] = [];

  const render = (focusClose: boolean): void => {
    if (sequence !== dialogSequence) return;
    renderDialog(
      album,
      currentTracks,
      loading,
      currentError,
      focusClose,
      albumPdfs,
    );
  };

  render(true);
  if (!dialog.open) dialog.showModal();

  void api
    .artworks(album.key)
    .then((response) => {
      if (sequence !== dialogSequence || response.pdfs.length === 0) return;
      albumPdfs = response.pdfs;
      render(false);
    })
    .catch(() => {
      // PDF pills are optional; the album dialog still renders.
    });

  if (cached) return;

  try {
    const response = await api.tracks(album.key, query);
    if (sequence !== dialogSequence) return;
    trackCache.set(cacheKey, response);
    currentTracks = response;
    loading = false;
    render(false);
  } catch (error) {
    if (sequence !== dialogSequence) return;
    loading = false;
    currentError = describe(error);
    render(false);
  }
}

/**
 * The album's deduplicated track comments, shown in the dialog header beneath
 * the tag pills. Comments are kept whole; the dialog body scrolls separately.
 */
function renderDialogComments(comments: string[]): HTMLElement | null {
  if (comments.length === 0) return null;

  const list = el('ul', {
    class: 'dialog-comments',
    'aria-label': 'Track comments',
  });
  for (const comment of comments) {
    list.append(
      el(
        'li',
        { class: 'dialog-comment', title: comment },
        ...linkifiedText(comment),
      ),
    );
  }
  return list;
}

function renderDialog(
  album: AlbumSummary,
  tracks: TracksResponse | null,
  loading: boolean,
  error?: string,
  focusClose = true,
  albumPdfs: AlbumPdf[] = [],
): void {
  const closeButton = el(
    'button',
    {
      class: 'dialog-close',
      type: 'button',
      'aria-label': 'Close',
      title: 'Close',
    },
    '×',
  );
  closeButton.addEventListener('click', dismissAlbumDialog);

  const metaText = albumMeta(album);
  const addedText = album.latest
    ? `Added ${formatDate(album.latest)}`
    : 'Added date unknown';

  const heading = el(
    'div',
    { class: 'dialog-heading' },
    el(
      'h2',
      { class: 'dialog-title', id: 'dialog-title', text: album.album },
    ),
    el(
      'p',
      { class: 'dialog-artist' },
      ...artistNodes(album.artists, album.artist),
    ),
    // Desktop keeps the metadata in the title column.
    el('p', {
      class: 'dialog-meta dialog-meta-heading',
      text: metaText,
    }),
    el('p', {
      class: 'dialog-added dialog-added-heading',
      text: addedText,
    }),
  );

  // Mobile moves the metadata into the header's full-width row with the
  // tags, comments, and actions.
  const details = el(
    'div',
    { class: 'dialog-details' },
    el('p', { class: 'dialog-meta dialog-meta-details', text: metaText }),
    el('p', { class: 'dialog-added dialog-added-details', text: addedText }),
  );

  // Comments sit directly above the tag pills, below the album metadata.
  const comments = renderDialogComments(album.comments ?? []);
  if (comments) details.append(comments);

  // Genres, regions, and series share one wrapping row: regions follow
  // genres, series follows regions, and the +N more control stays last.
  const tags = el('div', { class: 'dialog-genres tag-list' });
  appendTagChips(
    tags,
    album.genres,
    album.regions,
    { genres: 6, regions: 6 },
    (album.series ?? []).map(createSerieChip),
  );
  if (tags.childElementCount > 0) details.append(tags);

  const query = state.q.trim();
  const matchedCount = tracks
    ? tracks.tracks.filter((track) => track.matches).length
    : 0;
  const allTracksMatch =
    tracks !== null && matchedCount === tracks.tracks.length;
  const showAllTracks =
    tracks === null || state.dialogShowAllTracks || allTracksMatch;

  // The track filter gets its own full-width strip between the header and
  // the track list, and is absent when every track matches.
  let trackTools: HTMLElement | null = null;
  if (tracks && query && !allTracksMatch) {
    const modeButton = (showAll: boolean, label: string) => {
      const button = el('button', {
        class: 'track-filter-option',
        type: 'button',
        'aria-pressed': String(state.dialogShowAllTracks === showAll),
        text: label,
      });
      if (state.dialogShowAllTracks === showAll) {
        button.classList.add('is-active');
      }
      button.addEventListener('click', () => {
        if (state.dialogShowAllTracks === showAll) return;
        state.dialogShowAllTracks = showAll;
        renderDialog(album, tracks, loading, error, false, albumPdfs);
        dialog
          .querySelector<HTMLButtonElement>('.track-filter-option.is-active')
          ?.focus();
      });
      return button;
    };

    trackTools = el(
      'div',
      { class: 'dialog-track-tools' },
      el(
        'div',
        {
          class: 'dialog-track-filter',
          role: 'group',
          'aria-label': 'Track filter',
        },
        modeButton(false, 'Matching tracks'),
        modeButton(true, 'Show all'),
      ),
      el('p', {
        class: 'dialog-track-summary',
        text: state.dialogShowAllTracks
          ? `Showing all ${tracks.tracks.length} tracks (${matchedCount} match)`
          : `Showing ${matchedCount} of ${tracks.tracks.length} tracks matching this search`,
      }),
    );
  }

  const actions: HTMLElement[] = [];
  const playQuery = query && !showAllTracks ? query : null;
  if (playbackActionsAvailable() && (!playQuery || matchedCount > 0)) {
    const playUrl = `/play/${encodeURIComponent(album.key)}${
      playQuery ? `?q=${encodeURIComponent(playQuery)}` : ''
    }`;
    const playLink = el(
      'a',
      {
        class: 'dialog-play',
        href: playUrl,
        target: '_blank',
        rel: 'noopener',
        title: playLinkTitle(album.album),
      },
      playIcon(),
      el('span', {
        text: playLinkLabel(),
      }),
    );
    playLink.addEventListener('click', (event) => {
      handlePlayLink(event, () => {
        dismissAlbumDialog();
        return playAlbumNatively(album, playQuery);
      });
    });
    actions.push(playLink);

    if (state.audioStationLinkEnabled) {
      actions.push(
        el(
          'a',
          {
            class: 'dialog-fallback',
            href: playUrl,
            target: '_blank',
            rel: 'noopener',
            title: 'Play in Synology Audio Station',
          },
          el('span', { 'aria-hidden': 'true', text: '↗' }),
          el('span', { text: 'Audio Station' }),
        ),
      );
    }
  }

  for (const pdf of albumPdfs) {
    actions.push(
      el(
        'a',
        {
          class: 'dialog-artwork',
          href: `/api/albums/${encodeURIComponent(album.key)}/artworks/${encodeURIComponent(pdf.name)}`,
          target: '_blank',
          rel: 'noopener',
          title: `Open ${pdf.name}`,
        },
        el('span', { 'aria-hidden': 'true', text: '▤' }),
        el('span', { text: pdf.label }),
      ),
    );
  }

  actions.push(
    createShareButton({
      class: 'share-action',
      label: 'Share',
      title: `Share ${album.album} by ${album.artist}`,
      resolve: () => ({
        title: `${album.album} — ${album.artist}`,
        url: absoluteUrl(albumPath(album.key)),
      }),
    }),
  );

  if (actions.length > 0) {
    details.append(el('div', { class: 'dialog-actions' }, ...actions));
  }

  const dialogCover = el(
    'button',
    {
      class: 'dialog-cover-button',
      type: 'button',
      'aria-label': `View cover for ${album.album} by ${album.artist}`,
      title: 'View cover',
    },
    createCover(album, 'cover-large'),
  );
  dialogCover.addEventListener('click', () => {
    openCoverLightbox(album.key, album.album, album.artist);
  });

  const header = el(
    'div',
    { class: 'dialog-header' },
    dialogCover,
    heading,
    closeButton,
    details,
  );

  const body = el('div', { class: 'dialog-body' });
  if (loading) {
    body.setAttribute('aria-busy', 'true');
    body.append(
      el(
        'div',
        { class: 'dialog-status' },
        el('span', { class: 'spinner', 'aria-hidden': 'true' }),
        'Loading tracks…',
      ),
    );
  } else if (error) {
    body.append(el('p', { class: 'dialog-status dialog-status-error', text: error }));
  } else if (tracks) {
    const visibleTracks = showAllTracks
      ? tracks.tracks
      : tracks.tracks.filter((track) => track.matches);
    const commonGenres = commonTagKeys(tracks.tracks, 'genres', genreKey);
    const commonRegions = commonTagKeys(tracks.tracks, 'regions', regionKey);
    if (tracks.fallback === 'all-words') {
      body.append(
        el('p', {
          class: 'dialog-fallback-note',
          role: 'status',
          text: 'No exact phrase matches — showing tracks that contributed to this album’s match.',
        }),
      );
    }
    body.append(
      renderTrackGroups(
        { ...tracks, tracks: visibleTracks },
        {
          albumKey: album.key,
          album: album.album,
          artist: album.artist,
          tracks: tracks.tracks,
          albumGenres: album.genres,
          albumRegions: album.regions,
          commonGenres,
          commonRegions,
          playbackTracks: visibleTracks,
          playbackQuery: playQuery,
        },
        query && !showAllTracks
          ? 'No tracks in this album match this search.'
          : undefined,
      ),
    );
  }

  dialog.replaceChildren(
    el(
      'div',
      { class: 'dialog-inner' },
      header,
      ...(trackTools ? [trackTools] : []),
      body,
    ),
  );
  if (dialog.open && focusClose) closeButton.focus();
}

function renderTrackList(
  tracks: readonly Track[],
  context: AlbumTrackContext,
): HTMLElement {
  const list = el('ol', { class: 'track-list' });
  for (const track of tracks) {
    list.append(renderTrackRow(track, context));
  }
  return list;
}

function renderDiscHeading(
  tag: 'h3' | 'h4',
  label: string,
  coverKey: string | null,
  context: AlbumTrackContext,
): HTMLElement {
  const heading = el(tag, { class: 'disc-heading' });
  if (coverKey) {
    const image = el('img', {
      class: 'disc-cover-image',
      alt: '',
      decoding: 'async',
    });
    image.src = `/api/albums/${encodeURIComponent(context.albumKey)}/cover?disc=${encodeURIComponent(coverKey)}`;
    const button = el(
      'button',
      {
        class: 'disc-cover-button',
        type: 'button',
        title: `View ${label} cover`,
        'aria-label': `View ${label} cover`,
      },
      image,
    );
    // Keep the heading clean when this disc has no distinct cover file.
    button.hidden = true;
    image.addEventListener('load', () => {
      button.hidden = false;
    });
    image.addEventListener('error', () => {
      button.remove();
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openCoverLightbox(context.albumKey, context.album, context.artist, {
        key: coverKey,
        label,
      });
    });
    heading.append(button);
  }
  heading.append(el('span', { class: 'disc-heading-label', text: label }));
  return heading;
}

function renderTrackGroups(
  response: TracksResponse,
  context: AlbumTrackContext,
  emptyMessage = 'No tracks found for this album.',
): HTMLElement {
  const { tracks } = response;
  if (tracks.length === 0) {
    return el('p', { class: 'dialog-status', text: emptyMessage });
  }

  const visible = new Set(tracks);
  const sections = buildTrackSections(context.tracks);
  const showSectionHeadings = sections.length > 1;

  const container = el('div', { class: 'track-groups' });
  for (const section of sections) {
    if (section.kind === 'disc') {
      const discTracks = section.tracks.filter((track) => visible.has(track));
      if (discTracks.length === 0) continue;
      const group = el('section', { class: 'track-group' });
      if (showSectionHeadings) {
        group.append(
          renderDiscHeading(
            'h3',
            `Disc ${section.disc ?? 1}`,
            sectionCoverKey(section.tracks),
            context,
          ),
        );
      }
      group.append(renderTrackList(discTracks, context));
      container.append(group);
      continue;
    }

    const showLabelHeading = showSectionHeadings || section.discs.length > 1;
    const showDiscSubheadings = section.discs.length > 1;
    const visibleDiscs = section.discs
      .map((discGroup) => ({
        disc: discGroup.disc,
        tracks: discGroup.tracks.filter((track) => visible.has(track)),
      }))
      .filter((discGroup) => discGroup.tracks.length > 0);
    if (visibleDiscs.length === 0) continue;

    const group = el('section', { class: 'track-group' });
    if (showLabelHeading) {
      const sectionTracks = section.discs.flatMap((discGroup) =>
        discGroup.tracks,
      );
      group.append(
        renderDiscHeading(
          'h3',
          section.label,
          sectionCoverKey(sectionTracks),
          context,
        ),
      );
    }
    for (const discGroup of visibleDiscs) {
      if (showDiscSubheadings) {
        group.append(
          el('h4', {
            class: 'disc-heading',
            text: `Disc ${discGroup.disc ?? 1}`,
          }),
        );
      }
      group.append(renderTrackList(discGroup.tracks, context));
    }
    container.append(group);
  }
  return container;
}

/** Tag keys present on every track in the album. */
function commonTagKeys(
  tracks: readonly Track[],
  field: 'genres' | 'regions',
  keyFn: (name: string) => string,
): Set<string> {
  if (tracks.length === 0) return new Set();
  const first = tracks[0];
  if (!first) return new Set();

  const common = new Set((first[field] ?? []).map(keyFn));
  for (const track of tracks.slice(1)) {
    const keys = new Set((track[field] ?? []).map(keyFn));
    for (const key of [...common]) {
      if (!keys.has(key)) common.delete(key);
    }
  }
  return common;
}

function renderTrackRow(
  track: Track,
  context: AlbumTrackContext,
): HTMLElement {
  const titleRow: Array<Node | string> = [
    el('span', { class: 'track-title' }, ...trackTitleNodes(track.title)),
  ];
  if (!track.playable) titleRow.push(unsupportedFormatBadge());

  let playLink: HTMLElement | null = null;
  if (playbackActionsAvailable()) {
    const startIndex = context.playbackTracks.indexOf(track);
    playLink = el(
      'a',
      {
        class: 'track-play',
        href: `/play/track/${track.id}`,
        target: '_blank',
        rel: 'noopener',
        title: trackPlayTitle(track.title),
        'aria-label': trackPlayTitle(track.title),
      },
      playIcon(),
    );
    playLink.addEventListener('click', (event) => {
      if (startIndex < 0) return;
      handlePlayLink(event, () =>
        playAlbumTrackFromContext(context, track, startIndex),
      );
    });
  }

  const main = el(
    'div',
    { class: 'track-main' },
    el('span', { class: 'track-title-row' }, ...titleRow),
  );

  if (track.artist && track.artist !== track.albumArtist) {
    main.append(
      el(
        'span',
        { class: 'track-sub' },
        ...artistNodes(track.artists, track.artist),
      ),
    );
  }

  const composerRow = composerLine(track.composer, track.composers);
  if (composerRow) main.append(composerRow);

  const albumGenreNames = new Map(
    context.albumGenres.map((name): [string, string] => [genreKey(name), name]),
  );
  const albumRegionNames = new Map(
    context.albumRegions.map((name): [string, string] => [regionKey(name), name]),
  );
  const specificGenres = (track.genres ?? [])
    .filter((name) => !context.commonGenres.has(genreKey(name)))
    .map((name) => albumGenreNames.get(genreKey(name)) ?? name);
  const specificRegions = (track.regions ?? [])
    .filter((name) => !context.commonRegions.has(regionKey(name)))
    .map((name) => albumRegionNames.get(regionKey(name)) ?? name);

  const tags =
    specificGenres.length > 0 || specificRegions.length > 0
      ? el(
          'div',
          { class: 'track-tags', title: 'Tags specific to this track' },
          ...specificGenres.map((name) => createGenreChip(name)),
          ...specificRegions.map((name) => createRegionChip(name)),
        )
      : null;

  return el(
    'li',
    { class: `track-row${tags ? ' has-tags' : ''}` },
    el('span', {
      class: 'track-number',
      text: track.track === null ? '—' : String(track.track),
    }),
    main,
    ...(tags ? [tags] : []),
    el(
      'span',
      { class: 'track-actions' },
      el('span', {
        class: 'track-duration',
        text: formatDuration(track.duration),
      }),
      ...(playLink ? [playLink] : []),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Loading skeletons                                                   */
/* ------------------------------------------------------------------ */

function renderSkeletons(count = SKELETON_COUNT): void {
  if (count === 0) {
    albumGrid.replaceChildren();
    albumGrid.removeAttribute('aria-busy');
    return;
  }

  albumGrid.setAttribute('aria-busy', 'true');
  const cards = Array.from({ length: count }, () =>
    el(
      'div',
      { class: 'album-card skeleton-card', 'aria-hidden': 'true' },
      el('div', { class: 'skeleton-cover' }),
      el(
        'div',
        { class: 'skeleton-lines' },
        el('div', { class: 'skeleton-line skeleton-line-lg' }),
        el('div', { class: 'skeleton-line skeleton-line-sm' }),
        el('div', { class: 'skeleton-line' }),
      ),
    ),
  );
  albumGrid.replaceChildren(...cards);
}

function renderTrackSkeletons(count = SKELETON_COUNT): void {
  if (count === 0) {
    trackList.replaceChildren();
    trackList.removeAttribute('aria-busy');
    return;
  }

  trackList.setAttribute('aria-busy', 'true');
  const rows = Array.from({ length: count }, () =>
    el(
      'li',
      { class: 'track-result skeleton-track', 'aria-hidden': 'true' },
      el('div', { class: 'skeleton-cover skeleton-thumb' }),
      el(
        'div',
        { class: 'skeleton-lines' },
        el('div', { class: 'skeleton-line skeleton-line-lg' }),
        el('div', { class: 'skeleton-line skeleton-line-sm' }),
      ),
    ),
  );
  trackList.replaceChildren(...rows);
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

/**
 * Apply a committed query. The search dialog is the only editor, so every
 * application is deliberate and gets its own history entry.
 */
function applySearchValue(value: string): void {
  const trimmed = value.trim();
  if (trimmed === state.q) return;

  state.q = trimmed;
  searchInput.value = trimmed;
  syncSelectionsFromQuery();
  pushFilterState();

  renderFacets();
  renderRegions();
  renderSeries();
  renderActiveFilters();
  renderSearchTrigger();
  void loadResults(true);
}

/**
 * Overlay the header row on desktop: from the brand's right edge to the
 * search field's right edge. Narrow or wrapped layouts fall back to the
 * full-width sheet defined in CSS.
 */
function positionSearchDialog(): void {
  const fieldRect = searchFieldWrap.getBoundingClientRect();
  const brandRect = brand.getBoundingClientRect();
  const stacked =
    window.matchMedia('(max-width: 980px)').matches ||
    fieldRect.top > brandRect.top + 8;

  if (stacked) {
    searchDialog.style.removeProperty('--search-dialog-top');
    searchDialog.style.removeProperty('--search-dialog-left');
    searchDialog.style.removeProperty('--search-dialog-width');
    return;
  }

  const left = brandRect.right + 12;
  const width = Math.max(280, fieldRect.right - left);
  const top = Math.max(0, siteHeader.getBoundingClientRect().top + 6);

  searchDialog.style.setProperty('--search-dialog-top', `${top}px`);
  searchDialog.style.setProperty('--search-dialog-left', `${left}px`);
  searchDialog.style.setProperty('--search-dialog-width', `${width}px`);
}

/** Read the stored history; null means storage is unavailable. */
function loadStoredSearchHistory(): string[] | null {
  try {
    return parseSearchHistory(
      localStorage.getItem(SEARCH_HISTORY_KEY),
      state.searchHistoryLimit,
    );
  } catch {
    return null;
  }
}

function storeSearchHistory(history: string[]): void {
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history));
  } catch {
    // localStorage may be unavailable; the in-memory list still works.
  }
}

/** Record an explicit search: dialog submission or a link/filter search. */
function rememberSearchQuery(query: string): void {
  if (state.searchHistoryLimit <= 0) return;
  const stored = loadStoredSearchHistory();
  const history = rememberSearch(
    stored ?? searchHistory,
    query,
    state.searchHistoryLimit,
  );
  searchHistory = history;
  storeSearchHistory(history);
}

function showSearchHistoryEntry(value: string | undefined): void {
  const entry = value ?? '';
  searchInput.value = entry;
  searchInput.setSelectionRange(entry.length, entry.length);
}

function stepSearchHistory(direction: 'up' | 'down'): void {
  if (searchHistory.length === 0) return;
  if (direction === 'up') {
    if (searchHistoryIndex === -1) {
      searchHistoryDraft = searchInput.value;
      searchHistoryEntries = searchHistoryForDraft(
        searchHistory,
        searchHistoryDraft,
      );
      if (searchHistoryEntries.length === 0) return;
      searchHistoryIndex = 0;
    } else if (searchHistoryIndex < searchHistoryEntries.length - 1) {
      searchHistoryIndex += 1;
    }
    showSearchHistoryEntry(searchHistoryEntries[searchHistoryIndex]);
    return;
  }
  if (searchHistoryIndex > 0) {
    searchHistoryIndex -= 1;
    showSearchHistoryEntry(searchHistoryEntries[searchHistoryIndex]);
    return;
  }
  if (searchHistoryIndex === 0) {
    searchHistoryIndex = -1;
    showSearchHistoryEntry(searchHistoryDraft);
  }
}

/**
 * The newest entry is usually the query that was just submitted, which is also
 * the draft. Hide that duplicate so the first Up shows the previous search
 * instead of changing nothing.
 */
function searchHistoryForDraft(
  history: readonly string[],
  draft: string,
): string[] {
  const key = draft.trim().toLowerCase();
  return history.filter(
    (entry, index) => index !== 0 || entry.toLowerCase() !== key,
  );
}

function openSearchDialog(): void {
  if (searchDialog.open) return;

  const storedHistory = loadStoredSearchHistory();
  if (storedHistory) searchHistory = storedHistory;
  searchHistoryEntries = [];
  searchHistoryIndex = -1;
  searchHistoryDraft = state.q;
  searchHistoryHint.hidden =
    searchHistoryForDraft(searchHistory, state.q).length === 0;

  searchDialogInvoker =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  searchInput.value = state.q;
  positionSearchDialog();
  searchDialog.showModal();
  searchInput.focus();
  searchInput.select();
}

/** Close with the draft discarded; the header keeps the applied query. */
function closeSearchDialog(): void {
  if (!searchDialog.open) return;
  searchHistoryEntries = [];
  searchHistoryIndex = -1;
  suppressSearchOpen = searchDialogInvoker === searchTrigger;
  searchDialog.close();
}

/** Submit the draft: remember it, apply it, then close the dialog. */
function submitSearch(): void {
  const value = searchInput.value;
  rememberSearchQuery(value);
  applySearchValue(value);
  closeSearchDialog();
}

/** Keep sticky sidebars clear of a wrapped header. */
function syncHeaderHeight(): void {
  const header = document.querySelector<HTMLElement>('.site-header');
  if (!header) return;
  document.documentElement.style.setProperty(
    '--header-height',
    `${header.getBoundingClientRect().height}px`,
  );
  player.syncViewport();
}

function bindEvents(): void {
  window.addEventListener('popstate', handlePopState);
  window.addEventListener('resize', syncHeaderHeight);
  const header = document.querySelector<HTMLElement>('.site-header');
  if (header) new ResizeObserver(syncHeaderHeight).observe(header);
  syncHeaderHeight();

  shareSearchButton.addEventListener('click', () => {
    void shareLink({
      title: searchShareTitle(),
      url: absoluteUrl(buildSearchUrl()),
    }).then(reportShareOutcome);
  });

  setAllFacetsCollapsed(true);
  for (const disclosure of facetDisclosures) {
    disclosure.toggle.addEventListener('click', () => {
      const currentlyExpanded =
        disclosure.toggle.getAttribute('aria-expanded') === 'true';
      setFacetCollapsed(disclosure, currentlyExpanded);
    });
  }

  searchTrigger.addEventListener('pointerdown', () => {
    searchTriggerPointerDown = true;
  });
  searchTrigger.addEventListener('pointerup', () => {
    searchTriggerPointerDown = false;
  });
  searchTrigger.addEventListener('pointercancel', () => {
    searchTriggerPointerDown = false;
  });
  searchTrigger.addEventListener('focus', () => {
    // Pointer focus opens on click; keyboard focus opens immediately.
    if (searchTriggerPointerDown) return;
    if (suppressSearchOpen || searchDialog.open) return;
    openSearchDialog();
  });
  searchTrigger.addEventListener('blur', () => {
    suppressSearchOpen = false;
  });
  searchTrigger.addEventListener('click', () => {
    searchTriggerPointerDown = false;
    if (searchDialog.open) return;
    suppressSearchOpen = false;
    openSearchDialog();
  });
  // Typing while the header field is focused (for example after a dismissal)
  // reopens the dialog with the edit applied and the caret preserved.
  searchTrigger.addEventListener('input', (event) => {
    if (searchDialog.open) return;
    if (event instanceof InputEvent && event.isComposing) return;

    const draft = searchTrigger.value;
    const caret = searchTrigger.selectionStart ?? draft.length;
    searchTrigger.value = state.q;
    suppressSearchOpen = false;
    openSearchDialog();
    searchInput.value = draft;
    searchInput.setSelectionRange(caret, caret);
  });
  searchTrigger.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== '/') return;
    event.preventDefault();
    suppressSearchOpen = false;
    openSearchDialog();
  });
  searchTriggerButton.addEventListener('click', openSearchDialog);

  searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    submitSearch();
  });
  searchInput.addEventListener('input', () => {
    // Editing starts a fresh draft; the next Up captures it.
    searchHistoryEntries = [];
    searchHistoryIndex = -1;
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      // A search input otherwise consumes Escape to clear its text.
      event.preventDefault();
      closeSearchDialog();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (searchHistory.length === 0) return;

    event.preventDefault();
    stepSearchHistory(event.key === 'ArrowUp' ? 'up' : 'down');
  });
  searchHistoryPrev.addEventListener('click', () => {
    searchInput.focus();
    stepSearchHistory('up');
  });
  searchHistoryNext.addEventListener('click', () => {
    searchInput.focus();
    stepSearchHistory('down');
  });
  searchDialogClose.addEventListener('click', closeSearchDialog);
  searchDialog.addEventListener('cancel', () => {
    if (searchDialogInvoker === searchTrigger) suppressSearchOpen = true;
  });
  searchDialog.addEventListener('close', () => {
    // A close event can be queued while the user reopens the dialog; ignore
    // the stale event so it cannot clobber the new session's invoker.
    if (searchDialog.open) return;
    searchInput.value = state.q;
    searchDialogInvoker = null;
  });
  searchDialog.addEventListener('click', (event) => {
    if (event.target === searchDialog) closeSearchDialog();
  });
  window.addEventListener('resize', () => {
    if (searchDialog.open) positionSearchDialog();
  });

  coverflowFullscreenButton.addEventListener(
    'click',
    toggleCoverflowFullscreen,
  );
  document.addEventListener(
    'fullscreenchange',
    handleCoverflowFullscreenChange,
  );
  document.addEventListener(
    'visibilitychange',
    handleCoverflowVisibilityChange,
  );
  document.addEventListener('keydown', (event) => {
    if (
      event.key !== 'Escape' ||
      !coverflowExpanded ||
      isCoverflowNativeFullscreen()
    ) {
      return;
    }
    // A modal dialog owns Escape while it is open.
    if (document.querySelector('dialog[open]')) return;
    setCoverflowExpanded(false);
  });

  brand.addEventListener('click', (event) => {
    // Let modified clicks and non-primary buttons use the real home URL.
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    resetToHome();
  });

  modeAlbumsButton.addEventListener('click', () => setSearchMode('albums'));
  modeTracksButton.addEventListener('click', () => setSearchMode('tracks'));
  modeArtistsButton.addEventListener('click', () => setSearchMode('artists'));
  modePlaylistsButton.addEventListener('click', () =>
    setSearchMode('playlists'),
  );
  modePinsButton.addEventListener('click', () => setSearchMode('pins'));
  playAllButton.addEventListener('click', () => {
    player.keepQueueOpen();
    void playAllSearchResults();
  });

  mapUnplacedToggle.addEventListener('click', () => {
    const expanded =
      mapUnplacedToggle.getAttribute('aria-expanded') !== 'false';
    const next = !expanded;
    mapUnplacedToggle.setAttribute('aria-expanded', String(next));
    mapUnplacedPanel.hidden = !next;
  });

  genreSearch.addEventListener('input', () => {
    state.genreQuery = genreSearch.value;
    renderFacets();
  });

  regionSearch.addEventListener('input', () => {
    state.regionQuery = regionSearch.value;
    renderRegions();
  });

  serieSearch.addEventListener('input', () => {
    state.serieQuery = serieSearch.value;
    renderSeries();
  });

  clearSerieButton.addEventListener('click', clearSerie);

  const hasFacetSelection = (): boolean =>
    state.selectedGenres.length > 0 ||
    state.selectedRegions.length > 0 ||
    state.selectedSeries.length > 0;

  for (const input of genreModeInputs) {
    input.addEventListener('change', () => {
      if (!input.checked || !isFilterMode(input.value)) return;
      state.genreMode = input.value;
      if (hasFacetSelection()) applyFacetSelection();
      else renderModeControls();
    });
  }

  for (const input of regionModeInputs) {
    input.addEventListener('change', () => {
      if (!input.checked || !isFilterMode(input.value)) return;
      state.regionMode = input.value;
      if (hasFacetSelection()) applyFacetSelection();
      else renderModeControls();
    });
  }

  clearGenresButton.addEventListener('click', () => {
    if (state.selectedGenres.length === 0 && state.genreMode === 'any') {
      return;
    }
    state.selectedGenres = [];
    state.genreMode = 'any';
    applyFacetSelection();
  });

  clearRegionsButton.addEventListener('click', () => {
    if (state.selectedRegions.length === 0 && state.regionMode === 'any') {
      return;
    }
    state.selectedRegions = [];
    state.regionMode = 'any';
    applyFacetSelection();
  });

  toggleAllButton.addEventListener('click', () => {
    state.genreExpanded = !state.genreExpanded;
    renderFacets();
  });

  toggleAllRegionsButton.addEventListener('click', () => {
    state.regionExpanded = !state.regionExpanded;
    renderRegions();
  });

  toggleAllSeriesButton.addEventListener('click', () => {
    state.serieExpanded = !state.serieExpanded;
    renderSeries();
  });

  serieList.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.type !== 'checkbox') return;
    const key = target.dataset.serieKey;
    if (!key) return;
    const facet = state.seriesFacets.find((serie) => serie.key === key);
    if (facet) setSerieSelected(facet.name, target.checked);
  });

  genreList.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const key = target.dataset.genreKey;
    if (!key) return;
    const facet = state.facetByKey.get(key);
    if (facet) setGenreSelected(facet.name, target.checked);
  });

  regionList.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const key = target.dataset.regionKey;
    if (!key) return;
    const facet = state.regionByKey.get(key);
    if (facet) setRegionSelected(facet.name, target.checked);
  });

  activeFilters.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const removeClause = target.closest<HTMLElement>('[data-remove-clause]');
    if (removeClause) {
      const index = Number(removeClause.dataset.removeClause);
      const clauses = splitTopLevelAnd(state.q);
      if (
        Number.isInteger(index) &&
        index >= 0 &&
        index < clauses.length
      ) {
        clauses.splice(index, 1);
        applyQueryClauses(clauses);
      }
      return;
    }

    if (target.closest('[data-clear-filters]')) clearFilters();
  });

  loadMoreButton.addEventListener('click', () => void loadResults(false));

  $('#dismiss-error').addEventListener('click', hideError);
  $('#empty-clear').addEventListener('click', clearFilters);

  sessionButton.addEventListener('click', () => {
    if (!state.playbackEnabled) return;
    if (state.session.authenticated) void signOut();
    else openLoginDialog();
  });

  refreshButton.addEventListener('click', () => void reloadLibrary());

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      void pollStatus();
      refreshLiveModeIfDue();
    }
  });
  window.addEventListener('focus', () => {
    void pollStatus();
    refreshLiveModeIfDue();
  });
  window.addEventListener('online', () => {
    void pollStatus();
    refreshLiveModeIfDue();
  });
  window.addEventListener('offline', () => {
    if (!statusProbeInFlight) {
      scheduleStatusPoll(STATUS_RETRY_MIN_MS);
    }
  });
  document.addEventListener('auxclick', (event) => {
    if (state.audioStationLinkEnabled) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('a[href^="/play/"]')) event.preventDefault();
  });

  loginForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void submitLogin();
  });
  loginCancel.addEventListener('click', closeLoginDialog);
  loginDialog.addEventListener('click', (event) => {
    if (event.target === loginDialog) closeLoginDialog();
  });
  loginDialog.addEventListener('close', () => {
    loginPassword.value = '';
    setLoginError(null);
    state.pendingPlayAction = null;
    state.pendingPlayerResume = false;
    if (state.pendingPlayUrl) {
      state.pendingPlayUrl = null;
      state.loginRequestedFromUrl = false;
      syncUrl();
    }
  });

  searchHelpButton.addEventListener('click', () => {
    if (!searchHelpDialog.open) searchHelpDialog.showModal();
  });
  searchHelpClose.addEventListener('click', () => searchHelpDialog.close());
  searchHelpDialog.addEventListener('click', (event) => {
    const target = event.target;
    if (target === searchHelpDialog) {
      searchHelpDialog.close();
      return;
    }
    if (!(target instanceof Element)) return;
    const example = target.closest<HTMLElement>('[data-search-example]');
    const query = example?.dataset.searchExample;
    if (!query) return;
    searchHelpDialog.close();
    navigateToSearch(query);
  });

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dismissAlbumDialog();
  });
  dialog.addEventListener('close', () => {
    // Resume the full-screen Cover Flow slideshow paused by openCoverflowAlbum.
    ensureCoverflowSlideTimer();
    dialogSequence += 1;
    currentAlbum = null;
    updateDocumentTitle();
    if (suppressDialogCloseHistory) {
      suppressDialogCloseHistory = false;
      return;
    }
    // Opening an album pushes a history entry; closing it by any UI gesture
    // consumes that entry so Back continues from the previous app state.
    if (albumFromHistoryState()) {
      history.back();
    } else if (isAlbumPath(location.pathname)) {
      // A direct /album/<key> load has no app entry to consume. Replace it
      // with the underlying list instead of leaving the site.
      syncUrl({ album: null });
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement) {
      if (target.isContentEditable) return;
      if (target.closest('input, textarea, select')) return;
    }
    // A modal dialog owns the keyboard while it is open.
    if (document.querySelector('dialog[open]')) return;

    if (event.key === '/') {
      event.preventDefault();
      openSearchDialog();
      return;
    }
    if (event.key === '?') {
      event.preventDefault();
      if (!searchHelpDialog.open) searchHelpDialog.showModal();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

async function boot(): Promise<void> {
  void loadAbout();
  // Load the session first so cards render with the correct Play visibility.
  await loadSession();
  await loadLibrary();
  startStatusPolling();
  startLiveModeRefresh();
  handleLoginDeepLink();
  restorePendingAlbum();

  // A reload keeps history.state, so restore a dialog that was open when the
  // page was refreshed. Direct /album/ URLs are handled above.
  const album = albumFromHistoryState();
  if (
    album &&
    state.libraryReady &&
    !dialog.open &&
    !isAlbumPath(location.pathname)
  ) {
    void openAlbum(album, { recordHistory: false });
  }
}

setUnauthorizedHandler(() => {
  handleSessionLost({
    dialog: true,
    keepPlaying: player.hasActivePlayback(),
    resume: false,
  });
});

shareSearchButton.append(shareIcon());
renderViewSwitch();
buildSortMenu();
renderSearchOperatorSummary();
bindSearchOperatorButtons();
readUrlState();
lastSyncedUrl = currentUrl();
bindEvents();
void boot();
