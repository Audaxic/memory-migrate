# @audaxic/memory-migrate

Move existing memories from **Mem0** or **SuperMemory** into [Audaxic Memory](https://memory.audaxic.com).

> **Beta:** version 0.1 is published under the `beta` tag. Use `npx @audaxic/memory-migrate@beta`, or install it with `npm install -g @audaxic/memory-migrate@beta`.

The tool is deliberately conservative:

- **Dry run by default.** Nothing is written until you pass `--apply`.
- **Latest active memories only.** Old versions, forgotten memories, graph edges, documents, chunks, and embeddings are not imported.
- **No source deletion.** Your Mem0 or SuperMemory data is never modified.
- **Idempotent.** Re-running skips memories that were already imported.
- **Local snapshots.** Every run writes a JSONL snapshot and manifest under `.audaxic-migrations/`.
- **No telemetry.** Nothing is sent anywhere except the APIs you explicitly configure.

## Requirements

- Node.js 18 or newer
- A Mem0 or SuperMemory API key, or an export file
- An Audaxic Memory project API key

> **Billing:** Imported memories count as normal `memory_add` operations. Dry runs, skipped records, unchanged records, and failed records do not consume adds. If you are on Hobby (2,000 adds/month), a migration larger than your remaining balance will stop with a quota error and can be resumed after upgrading.

## Quick start

### Mem0 Platform

```bash
export MEM0_API_KEY="..."
export AUDAXIC_API_KEY="ak_..."

npx @audaxic/memory-migrate@beta mem0 --dry-run
npx @audaxic/memory-migrate@beta mem0 --apply
```

### Mem0 export file

```bash
npx @audaxic/memory-migrate@beta mem0 \
  --file ./mem0-export.json \
  --audaxic-key "$AUDAXIC_API_KEY" \
  --apply
```

Supported file shapes:

- Official OSS Qdrant migration artifact: `{ "kind": "mem0_oss_qdrant_export", "records": [...] }`
- Raw array of records
- `{ "records": [...] }`
- Platform page envelope `{ "count", "next", "previous", "results": [...] }`

### SuperMemory v5

```bash
export SUPERMEMORY_API_KEY="..."
export AUDAXIC_API_KEY="ak_..."

npx @audaxic/memory-migrate@beta supermemory --dry-run
npx @audaxic/memory-migrate@beta supermemory --apply
```

Migrate one namespace:

```bash
npx @audaxic/memory-migrate@beta supermemory \
  --namespace user_123 \
  --apply
```

### SuperMemory Settings export

```bash
npx @audaxic/memory-migrate@beta supermemory \
  --file ./supermemory-export.json \
  --audaxic-key "$AUDAXIC_API_KEY" \
  --apply
```

## What gets migrated

| Source | Imported |
|---|---|
| Mem0 Platform | Latest active memories, text, metadata, categories, timestamps, user/agent/app/run scopes |
| Mem0 OSS file | Text, metadata, timestamps, user/agent/run scopes, source hash |
| SuperMemory v5 | Latest non-forgotten memories, text, metadata, timestamps, namespace |
| SuperMemory export | Latest memories present in the export |

Not migrated:

- old memory versions and history
- graph relations
- forgotten or expired non-latest memories
- documents, chunks, original files
- embeddings

Source scope is preserved in metadata:

```json
{
  "import_source": "mem0",
  "import_source_id": "mem-uuid",
  "import_scope": "user:alice",
  "mem0_user_id": "alice",
  "mem0_agent_id": "coding-agent"
}
```

## Default mode: one Audaxic project

By default, all memories are imported into the project tied to your Audaxic API key. This is the right mode for a personal or single-team migration.

Source users, agents, apps, runs, and SuperMemory namespaces remain in metadata, but they do not create separate Audaxic projects.

```bash
npx @audaxic/memory-migrate@beta mem0 \
  --audaxic-key "$AUDAXIC_API_KEY" \
  --apply
```

## Advanced mode: one project per scope

If you need isolation between Mem0 users or SuperMemory namespaces, create the Audaxic projects and keys first, then pass a project map.

`audaxic-projects.json`:

```json
{
  "mem0": {
    "user:alice": "env:AUDAXIC_KEY_ALICE",
    "agent:support-bot": "env:AUDAXIC_KEY_SUPPORT_BOT"
  },
  "supermemory": {
    "namespace:user_123": "env:AUDAXIC_KEY_USER_123"
  }
}
```

```bash
npx @audaxic/memory-migrate@beta mem0 \
  --project-map ./audaxic-projects.json \
  --apply
```

Every discovered scope must be mapped. The dry run fails before writing if a mapping is missing. Values may be literal keys or `env:VARIABLE_NAME`.

## Verification and rollback

Every apply run prints its run directory:

```text
Run directory: .audaxic-migrations/2026-12-08T...-mem0-abc123
```

Verify that imported memories still exist:

```bash
npx @audaxic/memory-migrate@beta verify \
  --run .audaxic-migrations/... \
  --audaxic-key "$AUDAXIC_API_KEY"
```

Rollback only the memories recorded in that run:

```bash
npx @audaxic/memory-migrate@beta rollback \
  --run .audaxic-migrations/... \
  --audaxic-key "$AUDAXIC_API_KEY" \
  --confirm
```

Rollback never touches Mem0 or SuperMemory.

## Resuming

Re-run with the same run directory:

```bash
npx @audaxic/memory-migrate@beta mem0 \
  --resume .audaxic-migrations/... \
  --audaxic-key "$AUDAXIC_API_KEY" \
  --apply
```

The tool re-reads the destination catalog and skips `import_key`s that already exist.

## Common options

```text
--apply                  Write to Audaxic (default is dry run)
--audaxic-key <key>      Audaxic project key, or AUDAXIC_API_KEY
--audaxic-base-url <url> Override the Audaxic API base URL
--project-map <file>     Scope-to-key map for isolation mode
--state-dir <dir>        Snapshot and manifest directory
--limit <n>              Only process the first N memories
--since <date>           Only memories created on or after this date
--resume <dir>           Resume from an existing run
--batch-size <n>         Memories per import request (default 50)
--json                   Machine-readable summary
```

## Mem0 notes

Mem0 Platform does not expose a raw “export all” endpoint. This tool uses the paginated v3 memory list (`POST /v3/memories/`) with entity filters. It does not use Mem0’s `/v1/exports/` endpoint, which produces an LLM-synthesized schema result rather than raw memories.

Mem0 calls the run scope `session_id` on the list endpoint; the tool normalizes it to `run_id` in metadata.

Mem0 OSS users should export from their vector store first. The official Qdrant migration artifact is supported directly.

## SuperMemory notes

SuperMemory v5 is required. The tool lists namespaces and reads the latest non-forgotten memory version from each namespace. It does not use search to enumerate memories, and it does not reconstruct history or document links.

SuperMemory v3/v4 are legacy and scheduled to shut down. Upgrade to v5 before migrating.

## Security

- API keys are read from flags, environment variables, or `~/.config/audaxic/config.json`.
- Keys are never written to snapshots, manifests, summaries, or logs.
- Snapshots and manifests contain memory text and may contain personal data. They are written with owner-only permissions where the OS supports it.
- Use `--state-dir` on an encrypted volume if required.
- Do not commit `.audaxic-migrations/` to git.

## Development

```bash
npm install
npm run check
```

`npm run check` runs typecheck, unit tests, build, and a CLI end-to-end test against a mock Audaxic API.

## License

MIT
