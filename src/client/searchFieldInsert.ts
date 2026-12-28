/**
 * Pure helpers for the search dialog's clickable field buttons.
 *
 * The insertion point follows the current selection or caret:
 * - a non-empty selection is fielded in place (wrapped in quotes when it
 *   contains whitespace and is not already part of a quoted phrase);
 * - when the selection or targeted term already has a field name, the new
 *   field replaces that field name (or its alias) instead of nesting another
 *   prefix;
 * - a caret inside or immediately before a term, or right at its last
 *   character, prefixes that term;
 * - a caret in the gap before a later term prefixes that next term;
 * - a caret beyond the last term appends the prefix at the end.
 */

import {
  SEARCH_FIELD_ALIASES,
  type SearchField,
} from '../shared/searchFields.js';

export interface SearchFieldInsertion {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

interface FieldNameSpan {
  start: number;
  /** Index of the `:` that follows the field name. */
  end: number;
}

interface QueryTermSpan {
  start: number;
  end: number;
  quoted: boolean;
  fieldName: FieldNameSpan | null;
  fullWord: boolean;
  wholeField: boolean;
  /** Start of the quoted/unquoted value, after any `field:` and `=`/`==`. */
  valueStart: number;
}

const FIELD_PREFIXES = new Set(Object.keys(SEARCH_FIELD_ALIASES));

function nextNonSpaceIsOpenParen(query: string, from: number): boolean {
  for (let cursor = from; cursor < query.length; cursor += 1) {
    const character = query[cursor];
    if (character === undefined) return false;
    if (!/\s/.test(character)) return character === '(';
  }
  return false;
}

/** Index just past a quoted value, honoring backslash escapes. */
function skipQuotedValue(query: string, index: number): number {
  let cursor = index + 1;
  while (cursor < query.length) {
    const character = query[cursor];
    if (character === '\\' && cursor + 1 < query.length) {
      cursor += 2;
      continue;
    }
    if (character === '"') return cursor + 1;
    cursor += 1;
  }
  return cursor;
}

/**
 * Term spans matching the parser's tokenization. Parentheses and operators
 * are not terms, so a caret there resolves to the next actual term.
 */
function scanQueryTerms(query: string): QueryTermSpan[] {
  const terms: QueryTermSpan[] = [];
  let index = 0;

  while (index < query.length) {
    const character = query[index] ?? '';
    if (/\s/.test(character) || character === '(' || character === ')') {
      index += 1;
      continue;
    }

    const start = index;
    let fielded = false;
    let fieldNameEnd = -1;
    let cursor = index;
    while (cursor < query.length && /[A-Za-z0-9_-]/.test(query[cursor] ?? '')) {
      cursor += 1;
    }
    if (
      cursor > index &&
      query[cursor] === ':' &&
      FIELD_PREFIXES.has(query.slice(index, cursor).toLowerCase())
    ) {
      fielded = true;
      fieldNameEnd = cursor;
      index = cursor + 1;
    }

    let fullWord = false;
    let wholeField = false;
    if (query[index] === '=' && query[index + 1] === '=') {
      wholeField = true;
      index += 2;
    } else if (query[index] === '=') {
      fullWord = true;
      index += 1;
    }

    let quoted = false;
    let value = '';
    const valueStart = index;
    if (query[index] === '"') {
      quoted = true;
      index = skipQuotedValue(query, index);
    } else {
      while (
        index < query.length &&
        !/\s/.test(query[index] ?? '') &&
        query[index] !== '(' &&
        query[index] !== ')'
      ) {
        index += 1;
      }
      value = query.slice(valueStart, index);
    }

    const end = index;
    if (!fielded && !quoted && !fullWord && !wholeField) {
      const upper = value.trim().toUpperCase();
      if (upper === 'AND' || upper === 'OR') continue;
      if (upper === 'NOT' && nextNonSpaceIsOpenParen(query, end)) continue;
    }
    terms.push({
      start,
      end,
      quoted,
      fieldName: fielded ? { start, end: fieldNameEnd } : null,
      fullWord,
      wholeField,
      valueStart,
    });
  }

  return terms;
}

function clampSelection(
  draft: string,
  selectionStart: number,
  selectionEnd: number,
): [number, number] {
  const start = Math.min(Math.max(selectionStart, 0), draft.length);
  const end = Math.min(Math.max(selectionEnd, 0), draft.length);
  return start <= end ? [start, end] : [end, start];
}

function escapeQuotedValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function prefixAt(
  draft: string,
  insertAt: number,
  selectionStart: number,
  selectionEnd: number,
  prefix: string,
): SearchFieldInsertion {
  const value = draft.slice(0, insertAt) + prefix + draft.slice(insertAt);
  const shift = (position: number): number =>
    position >= insertAt ? position + prefix.length : position;
  return {
    value,
    selectionStart: shift(selectionStart),
    selectionEnd: shift(selectionEnd),
  };
}

function replaceFieldNameForSelection(
  draft: string,
  fieldName: FieldNameSpan,
  field: SearchField,
  selectionStart: number,
  selectionEnd: number,
): SearchFieldInsertion {
  const oldLength = fieldName.end - fieldName.start;
  const value =
    draft.slice(0, fieldName.start) + field + draft.slice(fieldName.end);
  const delta = field.length - oldLength;
  const map = (position: number): number => {
    if (position <= fieldName.start) return position;
    if (position >= fieldName.end) return position + delta;
    return fieldName.start + Math.min(position - fieldName.start, field.length);
  };
  return {
    value,
    selectionStart: map(selectionStart),
    selectionEnd: map(selectionEnd),
  };
}

function replaceFieldNameForCaret(
  draft: string,
  fieldName: FieldNameSpan,
  field: SearchField,
  caret: number,
): SearchFieldInsertion {
  const oldLength = fieldName.end - fieldName.start;
  const value =
    draft.slice(0, fieldName.start) + field + draft.slice(fieldName.end);
  const delta = field.length - oldLength;
  const nextCaret =
    caret >= fieldName.start && caret <= fieldName.end
      ? fieldName.start + field.length + 1
      : caret > fieldName.end
        ? caret + delta
        : caret;
  return { value, selectionStart: nextCaret, selectionEnd: nextCaret };
}

/** Apply a field prefix to the selected text or the caret's current term. */
export function insertSearchField(
  draft: string,
  selectionStart: number,
  selectionEnd: number,
  field: SearchField,
): SearchFieldInsertion {
  const [start, end] = clampSelection(draft, selectionStart, selectionEnd);
  const prefix = `${field}:`;
  const terms = scanQueryTerms(draft);

  if (start !== end) {
    // A selection touching an existing fielded term changes that term's
    // field name rather than inserting another field prefix.
    const fieldedTerm = terms.find(
      (term) =>
        term.fieldName !== null && start < term.end && end > term.start,
    );
    if (fieldedTerm?.fieldName) {
      return replaceFieldNameForSelection(
        draft,
        fieldedTerm.fieldName,
        field,
        start,
        end,
      );
    }

    const selected = draft.slice(start, end);
    const quotedTerm = terms.find(
      (term) => term.quoted && term.start <= start && end <= term.end,
    );
    if (quotedTerm) {
      return prefixAt(draft, quotedTerm.start, start, end, prefix);
    }
    if (/\s/.test(selected)) {
      const escaped = escapeQuotedValue(selected);
      const value =
        draft.slice(0, start) + prefix + `"${escaped}"` + draft.slice(end);
      const innerStart = start + prefix.length + 1;
      return {
        value,
        selectionStart: innerStart,
        selectionEnd: innerStart + escaped.length,
      };
    }
    return prefixAt(draft, start, start, end, prefix);
  }

  const caret = start;

  // Caret inside a term, immediately before it, or right at its last
  // character.
  const containing = terms.find(
    (term) => term.start <= caret && caret <= term.end,
  );
  if (containing) {
    if (containing.fieldName) {
      return replaceFieldNameForCaret(
        draft,
        containing.fieldName,
        field,
        caret,
      );
    }
    return prefixAt(draft, containing.start, caret, caret, prefix);
  }

  // Caret in the gap before a later term (whitespace, operators, or
  // parentheses): prefix that next term.
  const next = terms.find((term) => caret < term.start);
  if (next) {
    if (next.fieldName) {
      return replaceFieldNameForCaret(draft, next.fieldName, field, caret);
    }
    return prefixAt(draft, next.start, caret, caret, prefix);
  }

  // Caret beyond the last term (or no terms): append at the end.
  const separator = draft.length === 0 || /\s$/.test(draft) ? '' : ' ';
  const value = `${draft}${separator}${prefix}`;
  return {
    value,
    selectionStart: value.length,
    selectionEnd: value.length,
  };
}

/** The equality-prefix operators supported by the whole-word buttons. */
export type WholeWordOperator = '=' | '==';

function prefixedOperator(term: QueryTermSpan): string {
  return term.wholeField ? '==' : term.fullWord ? '=' : '';
}

function operatorStart(term: QueryTermSpan): number {
  return term.valueStart - prefixedOperator(term).length;
}

/** Apply or update the `=` / `==` prefix on the targeted selection/term. */
function applyWholeWordToTerm(
  draft: string,
  term: QueryTermSpan,
  alwaysQuote: boolean,
  operator: WholeWordOperator,
  selectionStart: number,
  selectionEnd: number,
): SearchFieldInsertion {
  if (alwaysQuote && !term.quoted) {
    const raw = draft.slice(term.valueStart, term.end);
    const escaped = escapeQuotedValue(raw);
    const start = operatorStart(term);
    const replacement = `${operator}"${escaped}"`;
    const value =
      draft.slice(0, start) + replacement + draft.slice(term.end);
    const contentStart = start + operator.length + 1;
    const delta = replacement.length - (term.end - start);
    const map = (position: number): number => {
      if (position < term.valueStart) return position;
      if (position <= term.end) {
        return (
          contentStart +
          Math.min(position - term.valueStart, escaped.length)
        );
      }
      return position + delta;
    };
    return {
      value,
      selectionStart: map(selectionStart),
      selectionEnd: map(selectionEnd),
    };
  }

  const prefixStart = operatorStart(term);
  const oldPrefix = draft.slice(prefixStart, term.valueStart);
  if (oldPrefix === operator) {
    return { value: draft, selectionStart, selectionEnd };
  }
  const value =
    draft.slice(0, prefixStart) + operator + draft.slice(term.valueStart);
  const delta = operator.length - oldPrefix.length;
  const map = (position: number): number => {
    if (position < prefixStart) return position;
    if (position < term.valueStart) {
      return prefixStart + Math.min(position - prefixStart, operator.length);
    }
    return position + delta;
  };
  return {
    value,
    selectionStart: map(selectionStart),
    selectionEnd: map(selectionEnd),
  };
}

/**
 * Apply `=` or `==` to the selection/term like a field button. With
 * `alwaysQuote`, the targeted value is always wrapped in quotes (even for a
 * single keyword).
 */
export function insertWholeWord(
  draft: string,
  selectionStart: number,
  selectionEnd: number,
  alwaysQuote = false,
  operator: WholeWordOperator = '=',
): SearchFieldInsertion {
  const [start, end] = clampSelection(draft, selectionStart, selectionEnd);
  const terms = scanQueryTerms(draft);

  if (start !== end) {
    const fieldedTerm = terms.find(
      (term) =>
        term.fieldName !== null && start < term.end && end > term.start,
    );
    if (fieldedTerm) {
      return applyWholeWordToTerm(
        draft,
        fieldedTerm,
        alwaysQuote,
        operator,
        start,
        end,
      );
    }
    const quotedTerm = terms.find(
      (term) => term.quoted && term.start <= start && end <= term.end,
    );
    if (quotedTerm) {
      return applyWholeWordToTerm(
        draft,
        quotedTerm,
        alwaysQuote,
        operator,
        start,
        end,
      );
    }
    const prefixedTerm = terms.find(
      (term) =>
        (term.fullWord || term.wholeField) &&
        start < term.end &&
        end > term.start,
    );
    if (prefixedTerm) {
      return applyWholeWordToTerm(
        draft,
        prefixedTerm,
        alwaysQuote,
        operator,
        start,
        end,
      );
    }
    const selected = draft.slice(start, end);
    if (alwaysQuote || /\s/.test(selected)) {
      const escaped = escapeQuotedValue(selected);
      const prefix = `${operator}"`;
      const value =
        draft.slice(0, start) + prefix + escaped + '"' + draft.slice(end);
      const innerStart = start + prefix.length;
      return {
        value,
        selectionStart: innerStart,
        selectionEnd: innerStart + escaped.length,
      };
    }
    return prefixAt(draft, start, start, end, operator);
  }

  const caret = start;
  const containing = terms.find(
    (term) => term.start <= caret && caret <= term.end,
  );
  const target = containing ?? terms.find((term) => caret < term.start);
  if (target) {
    return applyWholeWordToTerm(
      draft,
      target,
      alwaysQuote,
      operator,
      caret,
      caret,
    );
  }

  const separator = draft.length === 0 || /\s$/.test(draft) ? '' : ' ';
  if (alwaysQuote) {
    const value = `${draft}${separator}${operator}""`;
    const caretPosition = value.length - 1;
    return {
      value,
      selectionStart: caretPosition,
      selectionEnd: caretPosition,
    };
  }
  const value = `${draft}${separator}${operator}`;
  return { value, selectionStart: value.length, selectionEnd: value.length };
}

export type SearchOperator = 'and' | 'or' | 'not' | 'quote' | 'parens';

function wrapRange(
  draft: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string,
  selectionStart: number,
  selectionEnd: number,
): SearchFieldInsertion {
  const value =
    draft.slice(0, start) +
    prefix +
    draft.slice(start, end) +
    suffix +
    draft.slice(end);
  const map = (position: number): number => {
    if (position < start) return position;
    if (position <= end) return position + prefix.length;
    return position + prefix.length + suffix.length;
  };
  return {
    value,
    selectionStart: map(selectionStart),
    selectionEnd: map(selectionEnd),
  };
}

function quoteRange(
  draft: string,
  start: number,
  end: number,
  selectionStart: number,
  selectionEnd: number,
): SearchFieldInsertion {
  const raw = draft.slice(start, end);
  const escaped = escapeQuotedValue(raw);
  const value = draft.slice(0, start) + `"${escaped}"` + draft.slice(end);
  const contentStart = start + 1;
  const map = (position: number): number => {
    if (position < start) return position;
    if (position <= end) {
      return contentStart + Math.min(position - start, escaped.length);
    }
    return position + 2 + escaped.length - raw.length;
  };
  return {
    value,
    selectionStart: map(selectionStart),
    selectionEnd: map(selectionEnd),
  };
}

function isWrappedBy(
  draft: string,
  start: number,
  end: number,
  open: string,
  close: string,
): boolean {
  return (
    start > 0 &&
    end < draft.length &&
    draft[start - 1] === open &&
    draft[end] === close
  );
}

function isNotWrapped(draft: string, term: QueryTermSpan): boolean {
  return (
    term.start >= 4 &&
    draft.slice(term.start - 4, term.start) === 'NOT(' &&
    draft[term.end] === ')'
  );
}

function insertOperatorWordBefore(
  draft: string,
  pos: number,
  word: string,
  selectionStart: number,
  selectionEnd: number,
): SearchFieldInsertion {
  const previous = pos > 0 ? (draft[pos - 1] ?? '') : '';
  const leading =
    pos > 0 && !/\s/.test(previous) && previous !== '(' ? ' ' : '';
  return prefixAt(
    draft,
    pos,
    selectionStart,
    selectionEnd,
    `${leading}${word} `,
  );
}

function insertOperatorWordBehind(
  draft: string,
  pos: number,
  word: string,
  selectionStart: number,
  selectionEnd: number,
): SearchFieldInsertion {
  const next = draft[pos] ?? '';
  const trailing =
    pos >= draft.length ? ' ' : /\s/.test(next) ? '' : ' ';
  return prefixAt(draft, pos, selectionStart, selectionEnd, ` ${word}${trailing}`);
}

function quoteTermValue(
  draft: string,
  term: QueryTermSpan,
  selectionStart: number,
  selectionEnd: number,
): SearchFieldInsertion {
  if (term.quoted) {
    return { value: draft, selectionStart, selectionEnd };
  }
  return quoteRange(
    draft,
    term.valueStart,
    term.end,
    selectionStart,
    selectionEnd,
  );
}

/**
 * Clicking a Combine operator wraps or inserts it relative to the keyword at
 * the caret (or wraps the selection):
 * - AND/OR go before the keyword when the caret is within/in front of it,
 *   otherwise after it; a selection receives the operator before it.
 * - NOT, quote, and parentheses wrap the keyword or selected text.
 */
export function insertSearchOperator(
  draft: string,
  selectionStart: number,
  selectionEnd: number,
  operator: SearchOperator,
): SearchFieldInsertion {
  const [start, end] = clampSelection(draft, selectionStart, selectionEnd);
  const terms = scanQueryTerms(draft);
  const binary = operator === 'and' || operator === 'or';
  const word = operator === 'and' ? 'AND' : operator === 'or' ? 'OR' : '';

  if (start !== end) {
    const term = terms.find(
      (candidate) =>
        (candidate.fieldName !== null ||
          candidate.quoted ||
          candidate.fullWord) &&
        candidate.start <= start &&
        end <= candidate.end,
    );
    if (term) {
      if (binary) {
        return insertOperatorWordBefore(draft, term.start, word, start, end);
      }
      if (operator === 'not') {
        if (isNotWrapped(draft, term)) {
          return { value: draft, selectionStart: start, selectionEnd: end };
        }
        return wrapRange(draft, term.start, term.end, 'NOT(', ')', start, end);
      }
      if (operator === 'parens') {
        if (isWrappedBy(draft, term.start, term.end, '(', ')')) {
          return { value: draft, selectionStart: start, selectionEnd: end };
        }
        return wrapRange(draft, term.start, term.end, '(', ')', start, end);
      }
      return quoteTermValue(draft, term, start, end);
    }

    if (binary) {
      return insertOperatorWordBefore(draft, start, word, start, end);
    }
    if (operator === 'not') {
      return wrapRange(draft, start, end, 'NOT(', ')', start, end);
    }
    if (operator === 'parens') {
      return wrapRange(draft, start, end, '(', ')', start, end);
    }
    return quoteRange(draft, start, end, start, end);
  }

  const caret = start;
  const containing = terms.find(
    (term) => term.start <= caret && caret <= term.end,
  );
  let target: QueryTermSpan | undefined;
  let side: 'front' | 'behind';
  if (containing) {
    target = containing;
    side = caret < containing.end ? 'front' : 'behind';
  } else {
    const next = terms.find((term) => caret < term.start);
    if (next) {
      target = next;
      side = 'front';
    } else {
      target = terms[terms.length - 1];
      side = 'behind';
    }
  }

  if (!target) {
    const separator = draft.length === 0 || /\s$/.test(draft) ? '' : ' ';
    if (binary) {
      const value = `${draft}${separator}${word} `;
      return { value, selectionStart: value.length, selectionEnd: value.length };
    }
    const wrapper =
      operator === 'not' ? 'NOT()' : operator === 'parens' ? '()' : '""';
    const value = `${draft}${separator}${wrapper}`;
    const caretPosition = value.length - 1;
    return {
      value,
      selectionStart: caretPosition,
      selectionEnd: caretPosition,
    };
  }

  if (binary) {
    return side === 'front'
      ? insertOperatorWordBefore(draft, target.start, word, caret, caret)
      : insertOperatorWordBehind(draft, target.end, word, caret, caret);
  }
  if (operator === 'not') {
    if (isNotWrapped(draft, target)) {
      return { value: draft, selectionStart: caret, selectionEnd: caret };
    }
    return wrapRange(draft, target.start, target.end, 'NOT(', ')', caret, caret);
  }
  if (operator === 'parens') {
    if (isWrappedBy(draft, target.start, target.end, '(', ')')) {
      return { value: draft, selectionStart: caret, selectionEnd: caret };
    }
    return wrapRange(draft, target.start, target.end, '(', ')', caret, caret);
  }
  return quoteTermValue(draft, target, caret, caret);
}
