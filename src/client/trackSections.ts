import type { Track } from '../shared/types.js';

export interface DiscTrackGroup {
  disc: number | null;
  tracks: Track[];
}

export interface DiscTrackSection {
  kind: 'disc';
  disc: number | null;
  tracks: Track[];
}

export interface LabelTrackSection {
  kind: 'label';
  label: string;
  discs: DiscTrackGroup[];
}

export type TrackSection = DiscTrackSection | LabelTrackSection;

const sectionCollator = new Intl.Collator('en', {
  sensitivity: 'base',
  numeric: true,
});

function sourceLabelOf(track: Track): string | null {
  const value =
    typeof track.sourceLabel === 'string' ? track.sourceLabel.trim() : '';
  return value.length > 0 ? value : null;
}

function groupByDisc(tracks: readonly Track[]): DiscTrackGroup[] {
  const groups = new Map<number | null, Track[]>();
  for (const track of tracks) {
    const group = groups.get(track.disc);
    if (group) group.push(track);
    else groups.set(track.disc, [track]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a ?? 1) - (b ?? 1))
    .map(([disc, discTracks]) => ({ disc, tracks: discTracks }));
}

/**
 * Cover key shared by every track in a section, or null when any track is
 * missing one or the section mixes sources. Missing/unknown covers are omitted
 * on the client rather than falling back to the album cover.
 */
export function sectionCoverKey(tracks: readonly Track[]): string | null {
  let key: string | null = null;
  for (const track of tracks) {
    const value =
      typeof track.discCoverKey === 'string' ? track.discCoverKey : null;
    if (!value) return null;
    if (key === null) key = value;
    else if (key !== value) return null;
  }
  return key;
}

/**
 * Group album tracks into dialog sections.
 *
 * Tracks carrying a source label form one section per label, sorted
 * naturally. Unlabeled tracks fall back to one section per disc number and
 * come first, matching the raw album order where the plain title precedes
 * its " // <label>" variants. Grouping labeled tracks by label keeps sources
 * whose disc numbers collide separate.
 */
export function buildTrackSections(tracks: readonly Track[]): TrackSection[] {
  const unlabeled: Track[] = [];
  const labeled = new Map<string, Track[]>();

  for (const track of tracks) {
    const label = sourceLabelOf(track);
    if (label === null) {
      unlabeled.push(track);
      continue;
    }
    const group = labeled.get(label);
    if (group) group.push(track);
    else labeled.set(label, [track]);
  }

  const sections: TrackSection[] = [];
  for (const group of groupByDisc(unlabeled)) {
    sections.push({
      kind: 'disc',
      disc: group.disc,
      tracks: group.tracks,
    });
  }
  const labels = [...labeled.keys()].sort((a, b) =>
    sectionCollator.compare(a, b),
  );
  for (const label of labels) {
    const labelTracks = labeled.get(label);
    if (!labelTracks || labelTracks.length === 0) continue;
    sections.push({
      kind: 'label',
      label,
      discs: groupByDisc(labelTracks),
    });
  }
  return sections;
}
