#!/usr/bin/env node
import { Command } from 'commander'
import pc from 'picocolors'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fetchMem0Platform, readMem0File } from './adapters/mem0.js'
import { fetchSuperMemory, readSuperMemoryFile } from './adapters/supermemory.js'
import { executeMigration, rollbackRun, verifyRun } from './core/migrate.js'
import { loadProjectMap, resolveAudaxicKey } from './core/project-map.js'
import { RunStore } from './core/run-store.js'
import type { ProjectMapFile, SourceMemory, SourceName } from './types.js'

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }

const program = new Command()

function list(value: string, previous: string[] = []): string[] {
  return [...previous, value]
}

function audaxicOptions(command: Command): Command {
  return command
    .option('--audaxic-key <key>', 'Audaxic project API key (or AUDAXIC_API_KEY)')
    .option('--audaxic-base-url <url>', 'Audaxic API base URL')
    .option('--project-map <file>', 'JSON map of source scope to Audaxic key')
    .option('--state-dir <dir>', 'Directory for snapshots and manifests', '.audaxic-migrations')
    .option('--batch-size <n>', 'Memories per import request', (value) => Number(value), 50)
    .option('--apply', 'Write to Audaxic. Without this flag the run is a dry run.')
    .option('--dry-run', 'Preview only. This is the default.')
    .option('--json', 'Print the summary as JSON')
    .option('--resume <dir>', 'Resume from an existing run snapshot')
}

function requireKey(value: string | undefined, envName: string, label: string): string {
  const resolved = value || process.env[envName]
  if (!resolved) throw new Error(`${label} is required. Pass the flag or set ${envName}.`)
  return resolved
}

function resolveAudaxicConfig(options: { audaxicKey?: string; projectMap?: string }): {
  singleKey: string | null
  projectMap: ProjectMapFile | null
} {
  if (options.projectMap && options.audaxicKey) {
    throw new Error('Use either --audaxic-key (flatten) or --project-map (isolation), not both.')
  }
  if (options.projectMap) {
    return { singleKey: null, projectMap: loadProjectMap(options.projectMap) }
  }
  const key = resolveAudaxicKey(options.audaxicKey)
  if (!key) throw new Error('Audaxic API key is required. Pass --audaxic-key or set AUDAXIC_API_KEY.')
  return { singleKey: key, projectMap: null }
}

async function loadRecords(
  source: SourceName,
  options: {
    file?: string
    resume?: string
    apiKey?: string
    baseUrl?: string
    limit?: number
    since?: string
    userIds?: string[]
    agentIds?: string[]
    appIds?: string[]
    runIds?: string[]
    namespaces?: string[]
  },
): Promise<SourceMemory[]> {
  if (options.resume) {
    const store = RunStore.open(options.resume)
    return store.readSnapshot()
  }

  let records: SourceMemory[]
  if (source === 'mem0') {
    if (options.file) records = readMem0File(options.file)
    else {
      const apiKey = requireKey(options.apiKey, 'MEM0_API_KEY', 'Mem0 API key')
      records = await fetchMem0Platform({
        apiKey,
        baseUrl: options.baseUrl,
        userIds: options.userIds,
        agentIds: options.agentIds,
        appIds: options.appIds,
        runIds: options.runIds,
        limit: options.limit,
        since: options.since,
      })
    }
  } else {
    if (options.file) records = readSuperMemoryFile(options.file)
    else {
      const apiKey = requireKey(options.apiKey, 'SUPERMEMORY_API_KEY', 'SuperMemory API key')
      records = await fetchSuperMemory({
        apiKey,
        baseUrl: options.baseUrl,
        namespaces: options.namespaces,
        limit: options.limit,
        since: options.since,
      })
    }
  }

  if (options.limit && options.limit > 0) records = records.slice(0, options.limit)
  return records
}

function printSummary(summary: {
  source: string
  mode: string
  fetched: number
  unique: number
  selected: number
  imported: number
  skipped: number
  changed: number
  failed: number
  byScope: Record<string, number>
  byProject: Record<string, number>
}): void {
  console.log('')
  console.log(pc.bold(`${summary.source} migration (${summary.mode})`))
  console.log(`  fetched:  ${summary.fetched}`)
  console.log(`  unique:   ${summary.unique}`)
  console.log(`  selected: ${summary.selected}`)
  console.log(`  imported: ${summary.imported}`)
  console.log(`  skipped:  ${summary.skipped}`)
  console.log(`  changed:  ${summary.changed}`)
  console.log(`  failed:   ${summary.failed}`)
  const scopes = Object.entries(summary.byScope)
  if (scopes.length) {
    console.log(`  scopes:   ${scopes.map(([name, count]) => `${name} (${count})`).join(', ')}`)
  }
  const projects = Object.entries(summary.byProject)
  if (projects.length) {
    console.log(`  projects: ${projects.map(([name, count]) => `${name} (${count})`).join(', ')}`)
  }
}

async function runSource(source: SourceName, options: any): Promise<void> {
  if (options.apply && options.dryRun) throw new Error('Use either --apply or --dry-run, not both.')
  const { singleKey, projectMap } = resolveAudaxicConfig(options)
  const records = await loadRecords(source, {
    file: options.file,
    resume: options.resume,
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    limit: options.limit,
    since: options.since,
    userIds: options.userId,
    agentIds: options.agentId,
    appIds: options.appId,
    runIds: options.runId,
    namespaces: options.namespace,
  })

  if (!records.length) throw new Error('No memories matched the selected filters.')

  const outcome = await executeMigration({
    source,
    records,
    singleKey,
    projectMap,
    apply: options.apply === true && options.dryRun !== true,
    stateDir: path.resolve(options.stateDir),
    audaxicBaseUrl: options.audaxicBaseUrl,
    batchSize: options.batchSize,
    resumeDir: options.resume ? path.resolve(options.resume) : undefined,
  })

  if (options.json) {
    console.log(JSON.stringify(outcome.summary, null, 2))
  } else {
    printSummary(outcome.summary)
    console.log('')
    console.log(`Run directory: ${outcome.store.dir}`)
    if (!options.apply) {
      console.log(pc.yellow('Dry run. Nothing was written. Re-run with --apply to import.'))
    } else {
      console.log(`Verify:   audaxic-migrate verify --run "${outcome.store.dir}"`)
      console.log(`Rollback: audaxic-migrate rollback --run "${outcome.store.dir}" --confirm`)
    }
    if (outcome.errors.length) {
      console.log('')
      console.log(pc.red(`${outcome.errors.length} error(s):`))
      for (const error of outcome.errors.slice(0, 10)) console.log(`  ${error}`)
    }
  }

  if (outcome.summary.failed > 0) process.exitCode = 1
}

audaxicOptions(
  program
    .command('mem0')
    .description('Migrate memories from Mem0 Platform or a Mem0 export file')
    .option('--file <path>', 'Mem0 JSON export or the official OSS Qdrant artifact')
    .option('--api-key <key>', 'Mem0 API key (or MEM0_API_KEY)')
    .option('--base-url <url>', 'Mem0 API base URL', 'https://api.mem0.ai')
    .option('--limit <n>', 'Maximum memories to fetch', (value) => Number(value), 0)
    .option('--since <date>', 'Only memories created on or after this date')
    .option('--user-id <id>', 'Mem0 user scope (repeatable)', list)
    .option('--agent-id <id>', 'Mem0 agent scope (repeatable)', list)
    .option('--app-id <id>', 'Mem0 app scope (repeatable)', list)
    .option('--run-id <id>', 'Mem0 run scope (repeatable)', list),
).action(async (options) => {
  try {
    await runSource('mem0', options)
  } catch (error) {
    console.error(pc.red(error instanceof Error ? error.message : String(error)))
    process.exitCode = 1
  }
})

audaxicOptions(
  program
    .command('supermemory')
    .description('Migrate latest memories from SuperMemory v5')
    .option('--file <path>', 'SuperMemory settings export JSON')
    .option('--api-key <key>', 'SuperMemory API key (or SUPERMEMORY_API_KEY)')
    .option('--base-url <url>', 'SuperMemory API base URL', 'https://api.supermemory.ai')
    .option('--namespace <name>', 'Namespace to migrate (repeatable)', list)
    .option('--limit <n>', 'Maximum memories to fetch', (value) => Number(value), 0)
    .option('--since <date>', 'Only memories created on or after this date'),
).action(async (options) => {
  try {
    await runSource('supermemory', options)
  } catch (error) {
    console.error(pc.red(error instanceof Error ? error.message : String(error)))
    process.exitCode = 1
  }
})

program
  .command('verify')
  .description('Verify that a completed run exists in Audaxic')
  .requiredOption('--run <dir>', 'Run directory')
  .option('--audaxic-key <key>', 'Audaxic project API key')
  .option('--audaxic-base-url <url>', 'Audaxic API base URL')
  .option('--project-map <file>', 'Project map used for the run')
  .option('--json', 'Print JSON')
  .action(async (options) => {
    try {
      const store = RunStore.open(path.resolve(options.run))
      const manifest = store.readManifest()
      const source = manifest[0]?.source
      if (!source) throw new Error('Run has no manifest entries')
      const { singleKey, projectMap } = resolveAudaxicConfig(options)
      const result = await verifyRun(store.dir, source, singleKey, projectMap, options.audaxicBaseUrl)
      if (options.json) console.log(JSON.stringify(result, null, 2))
      else {
        console.log(`Checked ${result.checked} imported memories across ${result.projects} project(s).`)
        console.log(result.missing.length ? pc.red(`${result.missing.length} missing`) : pc.green('All present.'))
        for (const item of result.missing.slice(0, 20)) console.log(`  missing: ${item}`)
      }
      if (result.missing.length) process.exitCode = 1
    } catch (error) {
      console.error(pc.red(error instanceof Error ? error.message : String(error)))
      process.exitCode = 1
    }
  })

program
  .command('rollback')
  .description('Delete only the memories imported by a run')
  .requiredOption('--run <dir>', 'Run directory')
  .requiredOption('--confirm', 'Confirm the destructive rollback')
  .option('--audaxic-key <key>', 'Audaxic project API key')
  .option('--audaxic-base-url <url>', 'Audaxic API base URL')
  .option('--project-map <file>', 'Project map used for the run')
  .option('--json', 'Print JSON')
  .action(async (options) => {
    try {
      if (options.confirm !== true) throw new Error('Rollback requires --confirm.')
      const store = RunStore.open(path.resolve(options.run))
      const manifest = store.readManifest()
      const source = manifest[0]?.source
      if (!source) throw new Error('Run has no manifest entries')
      const { singleKey, projectMap } = resolveAudaxicConfig(options)
      const result = await rollbackRun(store.dir, source, singleKey, projectMap, options.audaxicBaseUrl)
      if (options.json) console.log(JSON.stringify(result, null, 2))
      else {
        console.log(`Deleted ${result.deleted} imported memories.`)
        for (const error of result.errors.slice(0, 20)) console.log(pc.red(`  ${error}`))
      }
      if (result.errors.length) process.exitCode = 1
    } catch (error) {
      console.error(pc.red(error instanceof Error ? error.message : String(error)))
      process.exitCode = 1
    }
  })

program
  .name('audaxic-migrate')
  .description('Migrate memories from Mem0 and SuperMemory into Audaxic Memory')
  .version(version)
  .showHelpAfterError()

program.parseAsync(process.argv).catch((error) => {
  console.error(pc.red(error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
})
