// Probe SQLite's built-in fuzzy-matching capabilities in node:sqlite and,
// when installed, SQLite Wasm: built-in functions/modules, FTS5 vocab terms,
// extension-loading behavior, and the absence of spellfix1.
//
// Run: node --import tsx scripts/prototypes/fuzzy-search/sqlite-capabilities.mjs
// Optional: npm install --no-save @sqlite.org/sqlite-wasm

import { DatabaseSync } from 'node:sqlite';

function values(rows, key) {
  return rows.map((row) => String(row[key]));
}

function interestingOptions(options, regex) {
  return options.filter((option) => regex.test(option));
}

function probeNative() {
  const db = new DatabaseSync(':memory:');
  const version = db.prepare('SELECT sqlite_version() AS v').get().v;
  const compileOptions = values(
    db.prepare('PRAGMA compile_options').all(),
    'compile_options',
  );
  const modules = values(
    db.prepare('SELECT name FROM pragma_module_list').all(),
    'name',
  );
  const functions = values(
    db.prepare('SELECT name FROM pragma_function_list').all(),
    'name',
  );

  let levenshteinError;
  try {
    db.prepare("SELECT levenshtein('kitten', 'sitting')").get();
    levenshteinError = 'unexpectedly succeeded';
  } catch (error) {
    levenshteinError = error.message;
  }

  const fuzzyFunctions = functions.filter((name) =>
    /(^|[^a-z])(edit|lev|fuzzy|spell|osa|damerau)/i.test(name),
  );
  const fuzzyModules = modules.filter((name) =>
    /(spell|fuzzy|lev|edit)/i.test(name),
  );

  let defaultExtension;
  try {
    db.loadExtension('nonexistent-spellfix');
    defaultExtension = 'unexpectedly loaded';
  } catch (error) {
    defaultExtension = error.message;
  }

  let allowedExtension;
  const extensionDb = new DatabaseSync(':memory:', { allowExtension: true });
  try {
    extensionDb.enableLoadExtension(true);
    extensionDb.loadExtension('nonexistent-spellfix');
    allowedExtension = 'unexpectedly loaded';
  } catch (error) {
    allowedExtension = error.message;
  } finally {
    extensionDb.close();
  }

  // Show what fts5vocab exposes for the existing trigram tokenizer.
  let vocabTerms;
  try {
    db.exec(`
      CREATE VIRTUAL TABLE trigram_demo USING fts5(
        text,
        tokenize = 'trigram'
      );
      INSERT INTO trigram_demo(text) VALUES ('beatles');
      CREATE VIRTUAL TABLE trigram_vocab USING fts5vocab(
        trigram_demo,
        'row'
      );
    `);
    vocabTerms = values(
      db.prepare('SELECT term FROM trigram_vocab ORDER BY term').all(),
      'term',
    );
  } catch (error) {
    vocabTerms = [`error: ${error.message}`];
  }

  db.close();
  return {
    version,
    compileOptions: interestingOptions(
      compileOptions,
      /FTS|JSON|RTREE|EXTENSION|TRIGRAM|LOAD/,
    ),
    modules: modules.filter((name) => /fts|vocab|spell|rtree/i.test(name)),
    fuzzyFunctions,
    fuzzyModules,
    levenshteinError,
    defaultExtension,
    allowedExtension,
    vocabTerms,
  };
}

async function probeWasm() {
  let module;
  try {
    module = await import('@sqlite.org/sqlite-wasm');
  } catch {
    return null;
  }
  const sqlite3 = await module.default();
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  try {
    const version = sqlite3.version.libVersion;
    const compileOptions = db
      .selectObjects('PRAGMA compile_options')
      .map((row) => String(row.compile_options));
    const modules = db
      .selectObjects('SELECT name FROM pragma_module_list')
      .map((row) => String(row.name));
    const functions = db
      .selectObjects('SELECT name FROM pragma_function_list')
      .map((row) => String(row.name));

    let ftsError = '';
    let ftsCount = null;
    try {
      db.exec(`
        CREATE VIRTUAL TABLE t USING fts5(text, tokenize = 'trigram');
        INSERT INTO t(text) VALUES ('abbey road');
      `);
      const rows = db.selectObjects(
        'SELECT COUNT(*) AS n FROM t WHERE t MATCH ?',
        ['"abbey road"'],
      );
      ftsCount = Number(rows[0].n);
    } catch (error) {
      ftsError = error.message;
    }
    return {
      version,
      compileOptions: interestingOptions(
        compileOptions,
        /FTS|JSON|RTREE|EXTENSION|TRIGRAM|LOAD/,
      ),
      modules: modules.filter((name) =>
        /fts|vocab|spell|rtree/i.test(name),
      ),
      fuzzyFunctions: functions.filter((name) =>
        /(^|[^a-z])(edit|lev|fuzzy|spell|osa|damerau)/i.test(name),
      ),
      ftsError,
      ftsCount,
    };
  } finally {
    db.close();
  }
}

const native = probeNative();
console.log('node:sqlite (native)');
console.log(`  SQLite version: ${native.version}`);
console.log(`  selected compile options: ${native.compileOptions.join(', ')}`);
console.log(`  FTS-related modules: ${native.modules.join(', ')}`);
console.log(
  `  fuzzy functions/modules: ${native.fuzzyFunctions.length} functions, ${native.fuzzyModules.length} modules`,
);
console.log(`  levenshtein() probe: ${native.levenshteinError}`);
console.log(`  loadExtension() default: ${native.defaultExtension}`);
console.log(
  `  loadExtension() with allowExtension: ${native.allowedExtension}`,
);
console.log(
  `  fts5vocab terms for trigram("beatles"): ${native.vocabTerms.join(', ')}`,
);

const wasm = await probeWasm();
console.log('\nSQLite Wasm (@sqlite.org/sqlite-wasm)');
if (!wasm) {
  console.log(
    '  not installed; run `npm install --no-save @sqlite.org/sqlite-wasm` to probe it',
  );
} else {
  console.log(`  SQLite version: ${wasm.version}`);
  console.log(
    `  selected compile options: ${wasm.compileOptions.join(', ')}`,
  );
  console.log(`  FTS-related modules: ${wasm.modules.join(', ')}`);
  console.log(
    `  fuzzy functions: ${wasm.fuzzyFunctions.length === 0 ? 'none' : wasm.fuzzyFunctions.join(', ')}`,
  );
  console.log(
    `  trigram MATCH("abbey road"): ${wasm.ftsError ? `error: ${wasm.ftsError}` : `${wasm.ftsCount} row(s)`}`,
  );
}
