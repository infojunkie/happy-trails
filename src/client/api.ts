import type {
  AboutResponse,
  AlbumPdfsResponse,
  AlbumSummary,
  AlbumsResponse,
  ArtistsResponse,
  GenresResponse,
  PinsResponse,
  PlaybackTrackMode,
  PlaylistTracksResponse,
  PlaylistsResponse,
  SessionResponse,
  SortKey,
  SortOrder,
  StatusResponse,
  TrackSearchResponse,
  TracksResponse,
} from '../shared/types.js';

export type UnauthorizedHandler = (url: string) => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

/**
 * Register the app-level reaction to a protected API request returning 401.
 * Login failures are excluded because a 401 there means bad credentials, not
 * an expired session.
 */
export function setUnauthorizedHandler(
  handler: UnauthorizedHandler | null,
): void {
  unauthorizedHandler = handler;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJson<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body === undefined
        ? {}
        : { 'Content-Type': 'application/json' }),
    },
  });
  if (!response.ok) {
    if (
      response.status === 401 &&
      !url.startsWith('/api/session/login')
    ) {
      try {
        unauthorizedHandler?.(url);
      } catch (error) {
        console.error('[api] unauthorized handler failed:', error);
      }
    }
    let message = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch {
      // Keep the generic message when the body is not JSON.
    }
    throw new ApiError(message, response.status);
  }
  return (await response.json()) as T;
}

function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  return requestJson<T>(url, init);
}

function postJson<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>(url, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export interface AlbumRequest {
  q: string;
  sort: SortKey;
  order: SortOrder;
  /** Random-sort seed; ignored by the other sort fields. */
  seed: number;
  offset: number;
  limit: number;
}

export const api = {
  about: (): Promise<AboutResponse> => getJson<AboutResponse>('/api/about'),

  status: (): Promise<StatusResponse> => getJson<StatusResponse>('/api/status'),

  session: (): Promise<SessionResponse> => getJson<SessionResponse>('/api/session'),

  login: (username: string, password: string): Promise<SessionResponse> =>
    postJson<SessionResponse>('/api/session/login', { username, password }),

  logout: (): Promise<SessionResponse> =>
    postJson<SessionResponse>('/api/session/logout', {}),

  genres: (): Promise<GenresResponse> => getJson<GenresResponse>('/api/genres'),

  playlists: (refresh = false): Promise<PlaylistsResponse> =>
    getJson<PlaylistsResponse>(
      `/api/playlists${refresh ? '?refresh=1' : ''}`,
    ),

  pins: (refresh = false, q = ''): Promise<PinsResponse> => {
    const params = new URLSearchParams();
    if (refresh) params.set('refresh', '1');
    if (q) params.set('q', q);
    const query = params.toString();
    return getJson<PinsResponse>(`/api/pins${query ? `?${query}` : ''}`);
  },

  playlistTracks: (
    id: string,
    offset: number,
    limit: number,
    signal?: AbortSignal,
    refresh = false,
  ): Promise<PlaylistTracksResponse> => {
    const params = new URLSearchParams({
      offset: String(offset),
      limit: String(limit),
    });
    if (refresh) params.set('refresh', '1');
    return getJson<PlaylistTracksResponse>(
      `/api/playlists/${encodeURIComponent(id)}/tracks?${params.toString()}`,
      signal ? { signal } : {},
    );
  },

  albums: (
    request: AlbumRequest,
    signal?: AbortSignal,
  ): Promise<AlbumsResponse> => {
    const params = new URLSearchParams();
    if (request.q) params.set('q', request.q);
    params.set('sort', request.sort);
    params.set('order', request.order);
    params.set('seed', String(request.seed));
    params.set('offset', String(request.offset));
    params.set('limit', String(request.limit));
    return getJson<AlbumsResponse>(
      `/api/albums?${params.toString()}`,
      signal ? { signal } : {},
    );
  },

  artists: (
    request: { q: string; offset: number; limit: number },
    signal?: AbortSignal,
  ): Promise<ArtistsResponse> => {
    const params = new URLSearchParams();
    if (request.q) params.set('q', request.q);
    params.set('offset', String(request.offset));
    params.set('limit', String(request.limit));
    return getJson<ArtistsResponse>(
      `/api/artists?${params.toString()}`,
      signal ? { signal } : {},
    );
  },

  searchTracks: (
    request: AlbumRequest,
    signal?: AbortSignal,
  ): Promise<TrackSearchResponse> => {
    const params = new URLSearchParams();
    if (request.q) params.set('q', request.q);
    params.set('sort', request.sort);
    params.set('order', request.order);
    params.set('seed', String(request.seed));
    params.set('offset', String(request.offset));
    params.set('limit', String(request.limit));
    return getJson<TrackSearchResponse>(
      `/api/tracks?${params.toString()}`,
      signal ? { signal } : {},
    );
  },

  playbackTracks: (
    request: AlbumRequest & { mode: PlaybackTrackMode },
    signal?: AbortSignal,
  ): Promise<TrackSearchResponse> => {
    const params = new URLSearchParams();
    params.set('mode', request.mode);
    if (request.q) params.set('q', request.q);
    params.set('sort', request.sort);
    params.set('order', request.order);
    params.set('seed', String(request.seed));
    params.set('offset', String(request.offset));
    params.set('limit', String(request.limit));
    return getJson<TrackSearchResponse>(
      `/api/playback/tracks?${params.toString()}`,
      signal ? { signal } : {},
    );
  },

  album: (key: string): Promise<AlbumSummary> =>
    getJson<AlbumSummary>(`/api/albums/${encodeURIComponent(key)}`),

  tracks: (key: string, query = ''): Promise<TracksResponse> => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    const search = params.toString();
    return getJson<TracksResponse>(
      `/api/albums/${encodeURIComponent(key)}/tracks${search ? `?${search}` : ''}`,
    );
  },

  artworks: (key: string): Promise<AlbumPdfsResponse> =>
    getJson<AlbumPdfsResponse>(
      `/api/albums/${encodeURIComponent(key)}/artworks`,
    ),
};
