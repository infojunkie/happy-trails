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
    if (query[index] === '=') {
      fullWord = true;
      index += 1;
    }

    let quoted = false;
    let value = '';
    if (query[index] === '"') {
      quoted = true;
      index = skipQuotedValue(query, index);
    } else {
      const valueStart = index;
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
    if (!fielded && !quoted && !fullWord) {
      const upper = value.trim().toUpperCase();
      if (upper === 'AND' || upper === 'OR') continue;
      if (upper === 'NOT' && nextNonSpaceIsOpenParen(query, end)) continue;
    }
    terms.push({
      start,
      end,
      quoted,
      fieldName: fielded ? { start, end: fieldNameEnd } : null,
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
