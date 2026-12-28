/**
 * Parser for the top search bar.
 *
 * Grammar (case-insensitive keywords):
 *
 *   expression := andExpr (OR andExpr)*
 *   andExpr    := primary ((AND)? primary)*
 *   primary    := NOT '(' expression ')' | '(' expression ')' | term
 *   term       := [field ':'] ['=' | '=='] (quoted | word)
 *   quoted     := '"' ... '"'
 *
 * Prefixing a value with `=` restricts a text term to whole-word boundaries
 * (`=beatles`, `album:="abbey road"`). `==` requests whole-field equality
 * (`artist:=="The Beatles"`, `album:==revolver`, `composer:=="John Lennon"`).
 * Bare terms search every indexed field.
 * Values may contain punctuation; spaces
 * require quotes. A query consisting only of unquoted, fieldless keywords is
 * treated as one quoted phrase. Unknown field names are treated as ordinary
 * text so titles containing colons still work. A malformed expression is
 * reported as null and the caller falls back to the pre-syntax search behavior.
 * NOT is recognized only when followed by an opening parenthesis, so a literal
 * word "NOT" stays searchable.
 */

import {
  SEARCH_FIELD_ALIASES,
  type SearchField,
} from './searchFields.js';

export { SEARCH_FIELDS, type SearchField } from './searchFields.js';

export interface SearchTermNode {
  kind: 'term';
  field: SearchField;
  value: string;
  quoted: boolean;
  /** True for the `=` whole-word operator (single word or quoted phrase). */
  fullWord?: true;
  /** True for the `==` whole-field operator. */
  wholeField?: true;
}

export interface SearchAndNode {
  kind: 'and';
  left: SearchNode;
  right: SearchNode;
}

export interface SearchOrNode {
  kind: 'or';
  left: SearchNode;
  right: SearchNode;
}

export interface SearchNotNode {
  kind: 'not';
  expr: SearchNode;
}

export type SearchNode =
  | SearchTermNode
  | SearchAndNode
  | SearchOrNode
  | SearchNotNode;

/**
 * Album-index columns holding the folded text for each substring-searchable
 * field. `track:` is resolved against the separate track index, and genre,
 * region, and series are matched exactly against their mapping tables.
 */
export const SEARCH_FIELD_COLUMNS: Readonly<
  Partial<Record<SearchField, string>>
> = {
  all: 'search_text',
  album: 'search_album',
  artist: 'search_artist',
  albumartist: 'search_albumartist',
  composer: 'search_composer',
};

const FIELD_ALIASES = new Map<string, SearchField>(
  Object.entries(SEARCH_FIELD_ALIASES),
);

type Token =
  | {
      type: 'term';
      field: SearchField;
      value: string;
      quoted: boolean;
      fullWord: boolean;
      wholeField: boolean;
    }
  | { type: 'op'; op: 'AND' | 'OR' }
  | { type: 'not' }
  | { type: 'lparen' }
  | { type: 'rparen' };

/**
 * Whether the next non-whitespace character is an opening parenthesis. NOT is
 * only an operator in `NOT(...)`; elsewhere it stays a searchable word.
 */
function nextNonSpaceIsOpenParen(input: string, from: number): boolean {
  for (let cursor = from; cursor < input.length; cursor += 1) {
    const character = input[cursor];
    if (character === undefined) return false;
    if (!/\s/.test(character)) return character === '(';
  }
  return false;
}

function tokenize(input: string): Token[] | null {
  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    const character = input[index];
    if (character === undefined) break;

    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (character === '(') {
      tokens.push({ type: 'lparen' });
      index += 1;
      continue;
    }
    if (character === ')') {
      tokens.push({ type: 'rparen' });
      index += 1;
      continue;
    }

    let field: SearchField = 'all';
    let cursor = index;
    while (
      cursor < input.length &&
      /[A-Za-z0-9_-]/.test(input[cursor] ?? '')
    ) {
      cursor += 1;
    }
    if (cursor > index && input[cursor] === ':') {
      const mapped = FIELD_ALIASES.get(
        input.slice(index, cursor).toLowerCase(),
      );
      if (mapped) {
        field = mapped;
        index = cursor + 1;
      }
    }

    let fullWord = false;
    let wholeField = false;
    if (input[index] === '=' && input[index + 1] === '=') {
      wholeField = true;
      index += 2;
    } else if (input[index] === '=') {
      fullWord = true;
      index += 1;
    }

    let value = '';
    let quoted = false;

    if (input[index] === '"') {
      quoted = true;
      index += 1;
      while (index < input.length) {
        const characterAt = input[index];
        if (characterAt === '\\' && index + 1 < input.length) {
          value += input[index + 1] ?? '';
          index += 2;
          continue;
        }
        if (characterAt === '"') {
          index += 1;
          break;
        }
        value += characterAt;
        index += 1;
      }
    } else {
      const valueStart = index;
      while (
        index < input.length &&
        !/\s/.test(input[index] ?? '') &&
        input[index] !== '(' &&
        input[index] !== ')'
      ) {
        index += 1;
      }
      value = input.slice(valueStart, index);
    }

    const trimmed = value.trim();
    if (!trimmed) return null;

    if (field === 'all' && !quoted && !fullWord && !wholeField) {
      const upper = trimmed.toUpperCase();
      if (upper === 'AND' || upper === 'OR') {
        tokens.push({ type: 'op', op: upper });
        continue;
      }
      if (upper === 'NOT' && nextNonSpaceIsOpenParen(input, index)) {
        tokens.push({ type: 'not' });
        continue;
      }
    }

    tokens.push({
      type: 'term',
      field,
      value: quoted ? value : trimmed,
      quoted,
      fullWord,
      wholeField,
    });
  }

  return tokens;
}

class Parser {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): SearchNode | null {
    if (this.tokens.length === 0) return null;
    const node = this.parseOr();
    return node && this.index === this.tokens.length ? node : null;
  }

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private parseOr(): SearchNode | null {
    let left = this.parseAnd();
    if (!left) return null;

    while (true) {
      const token = this.peek();
      if (token?.type !== 'op' || token.op !== 'OR') break;
      this.index += 1;
      const right = this.parseAnd();
      if (!right) return null;
      left = { kind: 'or', left, right };
    }
    return left;
  }

  private parseAnd(): SearchNode | null {
    let left = this.parsePrimary();
    if (!left) return null;

    while (true) {
      const token = this.peek();
      if (token?.type === 'op' && token.op === 'AND') {
        this.index += 1;
        const right = this.parsePrimary();
        if (!right) return null;
        left = { kind: 'and', left, right };
        continue;
      }
      if (
        token?.type === 'term' ||
        token?.type === 'lparen' ||
        token?.type === 'not'
      ) {
        const right = this.parsePrimary();
        if (!right) return null;
        left = { kind: 'and', left, right };
        continue;
      }
      return left;
    }
  }

  private parsePrimary(): SearchNode | null {
    const token = this.peek();
    if (!token) return null;

    if (token.type === 'not') {
      this.index += 1;
      if (this.peek()?.type !== 'lparen') return null;
      this.index += 1;
      const node = this.parseOr();
      if (!node || this.peek()?.type !== 'rparen') return null;
      this.index += 1;
      return { kind: 'not', expr: node };
    }

    if (token.type === 'lparen') {
      this.index += 1;
      const node = this.parseOr();
      if (!node || this.peek()?.type !== 'rparen') return null;
      this.index += 1;
      return node;
    }

    if (token.type === 'term') {
      this.index += 1;
      return {
        kind: 'term',
        field: token.field,
        value: token.value,
        quoted: token.quoted,
        ...(token.fullWord ? { fullWord: true as const } : {}),
        ...(token.wholeField ? { wholeField: true as const } : {}),
      };
    }

    return null;
  }
}

/** Build an implicit AND of all-field terms for each keyword. */
export function allWordsSearchQuery(
  keywords: readonly string[],
): SearchNode | null {
  let node: SearchNode | null = null;
  for (const keyword of keywords) {
    const term: SearchTermNode = {
      kind: 'term',
      field: 'all',
      value: keyword,
      quoted: false,
    };
    node = node ? { kind: 'and', left: node, right: term } : term;
  }
  return node;
}

export interface ParsedSearchQuery {
  node: SearchNode | null;
  /**
   * Set when the whole input is a plain list of unquoted fieldless keywords
   * that was collapsed into one implicit phrase. null for explicit quotes,
   * fields, operators, and malformed expressions.
   */
  implicitPhrase: string[] | null;
  /**
   * All-words AND fallback for a multi-keyword implicit phrase; null when no
   * fallback applies.
   */
  fallbackNode: SearchNode | null;
}

export function parseSearchQueryDetailed(input: string): ParsedSearchQuery {
  const tokens = tokenize(input);
  if (!tokens) {
    return { node: null, implicitPhrase: null, fallbackNode: null };
  }

  // A query made only of unquoted, fieldless keywords is a phrase, not an
  // implicit AND. Use AND/OR or quotes to search the words independently.
  // Rebuild the phrase from token values so an explicit `all:` prefix is not
  // included in the text.
  const keywords: string[] = [];
  let keywordOnly = tokens.length > 0;
  for (const token of tokens) {
    if (
      token.type !== 'term' ||
      token.field !== 'all' ||
      token.quoted ||
      token.fullWord ||
      token.wholeField
    ) {
      keywordOnly = false;
      break;
    }
    keywords.push(token.value);
  }
  if (keywordOnly) {
    return {
      node: {
        kind: 'term',
        field: 'all',
        value: keywords.join(' '),
        quoted: true,
      },
      implicitPhrase: keywords,
      fallbackNode:
        keywords.length > 1 ? allWordsSearchQuery(keywords) : null,
    };
  }

  return {
    node: new Parser(tokens).parse(),
    implicitPhrase: null,
    fallbackNode: null,
  };
}

export function parseSearchQuery(input: string): SearchNode | null {
  return parseSearchQueryDetailed(input).node;
}
