import {
  parseSearchQueryDetailed,
  type SearchNode,
  type SearchTermNode,
} from './searchQuery.js';
import { searchTokens } from './search.js';

/** Pre-syntax behavior: every whitespace-separated token, all fields, ANDed. */
export function legacySearchNode(input: string): SearchNode | null {
  let node: SearchNode | null = null;
  for (const token of searchTokens(input)) {
    const term: SearchNode = {
      kind: 'term',
      field: 'all',
      value: token,
      quoted: false,
    };
    node = node
      ? { kind: 'and', left: node, right: term }
      : term;
  }
  return node;
}

/** Exact AST plus the all-words fallback for an unquoted keyword phrase. */
export interface QueryPlan {
  exactAst: SearchNode | null;
  fallbackAst: SearchNode | null;
  implicitPhrase: string[] | null;
}

export function queryPlan(q: string): QueryPlan {
  const trimmed = q.trim();
  if (!trimmed) {
    return { exactAst: null, fallbackAst: null, implicitPhrase: null };
  }
  const parsed = parseSearchQueryDetailed(q);
  return {
    exactAst: parsed.node ?? legacySearchNode(trimmed),
    fallbackAst: parsed.node ? parsed.fallbackNode : null,
    implicitPhrase: parsed.implicitPhrase,
  };
}

/**
 * Positive term leaves of a query AST. Terms under NOT are exclusions and do
 * not contribute to why an album matched.
 */
export function positiveSearchTerms(node: SearchNode | null): SearchTermNode[] {
  if (!node) return [];
  switch (node.kind) {
    case 'term':
      return [node];
    case 'and':
    case 'or':
      return [
        ...positiveSearchTerms(node.left),
        ...positiveSearchTerms(node.right),
      ];
    case 'not':
      return [];
  }
}
