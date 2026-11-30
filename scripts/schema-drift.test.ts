import fs from 'fs'
import path from 'path'
import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import * as schema from '@/lib/db/schema'
import { SCHEMA_SQL } from '@/lib/db/schema-sql.generated'

/**
 * Guards the runtime bootstrap path (scripts/ensure-db.ts) against drift from
 * the Drizzle schema. A column added to lib/db/schema.ts but forgotten in the
 * bootstrap SQL only shows up as a runtime "column does not exist" — that is
 * what hid `transaction.isSuperadmin`.
 *
 * Drizzle is the source of truth: every table and column it declares must also
 * exist in supabase_apply_0000.sql plus the 0001-0004 migrations, and the
 * embedded copy the Worker uses must match those files byte for byte.
 */

const DRIZZLE_DIR = path.join(process.cwd(), 'drizzle')

const BOOTSTRAP_FILES = [
  'supabase_apply_0000.sql',
  '0001_account_display_name.sql',
  '0002_bank_account_statement_profile.sql',
  '0003_access_flow.sql',
  '0004_access_request_email.sql',
]

function fail(message: string): never {
  throw new Error(message)
}

/** Drops `-- line comments` while respecting quoted identifiers/literals. */
function stripComments(sql: string): string {
  let out = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i]
    if (quote) {
      out += char
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      out += char
      continue
    }
    if (char === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++
      out += '\n'
      continue
    }
    out += char
  }
  return out
}

/** Splits on `;` at depth 0, ignoring separators inside quotes or parentheses. */
function splitStatements(sql: string): string[] {
  const statements: string[] = []
  let current = ''
  let depth = 0
  let quote: '"' | "'" | null = null

  for (const char of sql) {
    if (quote) {
      current += char
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ';' && depth === 0) {
      if (current.trim()) statements.push(current.trim())
      current = ''
      continue
    }
    current += char
  }

  if (current.trim()) statements.push(current.trim())
  return statements
}

/** Splits a column/constraint list on top-level commas. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0
  let quote: '"' | "'" | null = null

  for (const char of body) {
    if (quote) {
      current += char
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += char
  }

  if (current.trim()) parts.push(current.trim())
  return parts
}

/** First identifier in a fragment, quoted or bare. */
function readIdentifier(fragment: string): string | null {
  const match = fragment.match(/^\s*(?:"([^"]+)"|([A-Za-z_][\w$]*))/)
  return match ? (match[1] ?? match[2]) : null
}

type TableShape = Map<string, Set<string>>

const TABLE_CONSTRAINT = /^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|EXCLUDE)\b/i

/** Collects the tables and columns the bootstrap SQL creates. */
function collectSqlShape(sql: string, shape: TableShape): void {
  for (const statement of splitStatements(stripComments(sql))) {
    if (/^CREATE\s+TABLE\b/i.test(statement)) {
      const rest = statement.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i, '')
      const table = readIdentifier(rest)
      if (!table) continue

      const open = rest.indexOf('(')
      const body = rest.slice(open + 1, rest.lastIndexOf(')'))
      const columns = shape.get(table) ?? new Set<string>()

      for (const item of splitTopLevel(body)) {
        if (TABLE_CONSTRAINT.test(item)) continue
        const column = readIdentifier(item)
        if (column) columns.add(column)
      }
      shape.set(table, columns)
      continue
    }

    if (/^ALTER\s+TABLE\b/i.test(statement)) {
      const rest = statement.replace(/^ALTER\s+TABLE\s+(?:ONLY\s+)?/i, '')
      const table = readIdentifier(rest)
      const tableToken = rest.match(/^\s*(?:"[^"]+"|[A-Za-z_][\w$]*)/)
      if (!table || !tableToken) continue

      const afterTable = rest.slice(tableToken[0].length)
      const addColumn = afterTable.match(/^\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?/i)
      if (!addColumn) continue

      const column = readIdentifier(afterTable.slice(addColumn[0].length))
      if (!column) continue

      const columns = shape.get(table) ?? new Set<string>()
      columns.add(column)
      shape.set(table, columns)
    }
  }
}

const shape: TableShape = new Map()

for (const file of BOOTSTRAP_FILES) {
  const filePath = path.join(DRIZZLE_DIR, file)
  if (!fs.existsSync(filePath)) {
    fail(`Bootstrap SQL file is missing: drizzle/${file}`)
  }
  const sql = fs.readFileSync(filePath, 'utf8')
  collectSqlShape(sql, shape)

  // The Worker has no filesystem and applies SCHEMA_SQL instead — a stale copy
  // silently bootstraps a different schema than Node does.
  const embedded = SCHEMA_SQL[file]
  if (embedded === undefined) {
    fail(
      `lib/db/schema-sql.generated.ts has no entry for drizzle/${file}; copy the file contents into SCHEMA_SQL.`
    )
  }
  if (embedded.trim() !== sql.trim()) {
    fail(
      `lib/db/schema-sql.generated.ts is stale for drizzle/${file}; SCHEMA_SQL must match the file so Workers bootstrap the same schema as Node.`
    )
  }
}

// A parser regression would trivially "pass" every check below.
if (shape.size < 10) {
  fail(`Parsed only ${shape.size} tables from the bootstrap SQL — the parser is broken, not the schema.`)
}

const problems: string[] = []
let checkedTables = 0
let checkedColumns = 0

for (const [exportName, value] of Object.entries(schema)) {
  if (!is(value, PgTable)) continue

  const table = value as PgTable
  const tableName = getTableName(table)
  if (typeof tableName !== 'string') continue
  checkedTables++

  const sqlColumns = shape.get(tableName)
  if (!sqlColumns) {
    problems.push(`table "${tableName}" (schema.${exportName}) is never created by the bootstrap SQL`)
    continue
  }

  for (const column of Object.values(getTableColumns(table))) {
    checkedColumns++
    if (!sqlColumns.has(column.name)) {
      problems.push(
        `column "${tableName}"."${column.name}" (schema.${exportName}) is missing from the bootstrap SQL (supabase_apply_0000 + 0001-0004)`
      )
    }
  }
}

if (checkedTables === 0) {
  fail('No Drizzle tables found in lib/db/schema.ts — the drift test checked nothing.')
}

if (problems.length > 0) {
  fail(
    `Drizzle schema and runtime bootstrap SQL disagree (${problems.length} problem(s)):\n  - ${problems.join(
      '\n  - '
    )}\nAdd the missing DDL to drizzle/ and copy it into lib/db/schema-sql.generated.ts.`
  )
}

console.log(
  `✅ [schema-drift] ${checkedTables} tables / ${checkedColumns} columns in lib/db/schema.ts all exist in the bootstrap SQL (${BOOTSTRAP_FILES.length} files, embedded copy in sync).`
)
