// The query parser is shared with the browser client so card-click query
// composition can inspect the same AST as the server. Keep this re-export for
// existing server-side imports.
export * from '../shared/searchQuery.js';
