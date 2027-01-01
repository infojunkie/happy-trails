/**
 * Search text for a clickable track title. Titles conventionally append a
 * bracketed suffix such as "[Remastered 2011]"; drop that suffix when it is a
 * complete square-bracket group. Unclosed brackets keep the full title, and a
 * title whose prefix is empty (for example "[Intro]") still searches by its
 * full title so every track title stays clickable.
 */
export function trackTitleQueryName(title: string): string {
  const trimmed = title.trim();
  const open = trimmed.indexOf('[');
  if (open >= 0 && trimmed.indexOf(']', open + 1) >= 0) {
    const prefix = trimmed.slice(0, open).trim();
    if (prefix.length > 0) return prefix;
  }
  return trimmed;
}

/** Whole-word `track:=` query for a track title. */
export function trackTitleQueryFor(title: string): string {
  const name = trackTitleQueryName(title);
  const escaped = name.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `track:="${escaped}"`;
}

/** Clickable track title parts sit between these exact separators. */
const TRACK_TITLE_SEPARATORS = [' = ', ' / ', ': '] as const;

export type TrackTitlePart =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; name: string; query: string };

function isOnlyBracketGroups(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[')) return false;
  let index = 0;
  while (index < trimmed.length) {
    while (trimmed[index] === ' ') index += 1;
    if (index >= trimmed.length) return true;
    if (trimmed[index] !== '[') return false;
    const close = trimmed.indexOf(']', index + 1);
    if (close < 0) return false;
    index = close + 1;
  }
  return true;
}

/**
 * Split a track title into clickable parts around ` = `, ` / `, `: `, and
 * parentheses, preserving the separator text for display. Parenthesized text
 * becomes its own clickable part. Separators inside square brackets belong to
 * the bracketed suffix and do not split the title.
 */
export function trackTitleParts(title: string): TrackTitlePart[] {
  const parts: TrackTitlePart[] = [];
  let buffer = '';
  let bracketDepth = 0;

  const pushText = (text: string): void => {
    if (text.length === 0) return;
    const last = parts[parts.length - 1];
    if (last?.kind === 'text') last.text += text;
    else parts.push({ kind: 'text', text });
  };

  const flush = (): void => {
    const text = buffer;
    buffer = '';
    if (text.length === 0) return;
    const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    const leading = match?.[1] ?? '';
    const core = match?.[2] ?? text;
    const trailing = match?.[3] ?? '';
    if (core.length === 0) {
      pushText(text);
      return;
    }
    // A bracket-only segment after another link is a suffix that drifted
    // behind a separator or parenthetical; keep it as display text instead of
    // making the bracketed words a search term.
    if (
      parts.some((part) => part.kind === 'link') &&
      isOnlyBracketGroups(core)
    ) {
      pushText(text);
      return;
    }
    pushText(leading);
    const name = trackTitleQueryName(core);
    parts.push({
      kind: 'link',
      text: core,
      name: name || core,
      query: trackTitleQueryFor(core),
    });
    pushText(trailing);
  };

  for (let index = 0; index < title.length; ) {
    const character = title[index];
    if (character === '[') {
      bracketDepth += 1;
      buffer += character;
      index += 1;
      continue;
    }
    if (character === ']') {
      if (bracketDepth > 0) bracketDepth -= 1;
      buffer += character;
      index += 1;
      continue;
    }
    if (bracketDepth === 0) {
      const separator = TRACK_TITLE_SEPARATORS.find((candidate) =>
        title.startsWith(candidate, index),
      );
      if (separator !== undefined) {
        flush();
        pushText(separator);
        index += separator.length;
        continue;
      }
      if (character === '(' || character === ')') {
        flush();
        pushText(character);
        index += 1;
        continue;
      }
    }
    buffer += character;
    index += 1;
  }
  flush();
  return parts;
}
