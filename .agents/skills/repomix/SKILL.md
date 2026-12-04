---
name: repomix
description: >-
  Packs the repository and conversation handoff context into a single AI-friendly
  file using `npx repomix` so other agents, subagents, or swarm workers can quickly
  understand the codebase and prior decisions without leaking secrets. Use when the
  user asks to package context for another agent, generate a repomix bundle, or
  perform a multi-agent handoff.
---

# Repomix Multi-Agent Context Handoff

Use `repomix` (verified available via `npx --yes repomix`) to pack this workspace
into a clean, token-efficient context bundle that another agent can read immediately.

## Mandatory Safety Rules
- **Never pack secrets**: Always exclude `ApiSecrets.gs`, `local_secrets.py`,
  `.worker.env`, `.clasprc.json`, and `bridge_config.json`. Keep Repomix's built-in
  security check enabled (do not pass `--no-security-check`).
- **Never commit packed bundles**: Write outputs to `repomix-output.*` (gitignored)
  or the conversation artifact `scratch/` directory, and never `git add` them.
- **Exclude noisy/large artifacts**: Exclude raw transcripts, spreadsheets, PDFs,
  images, and local scratch dumps so receiving agents do not waste context tokens.

## Standard Ignore Pattern (Workspace Default)
```text
ApiSecrets.gs,local_secrets.py,.worker.env,.clasprc.json,bridge_config.json,conversation_history/transcript*.jsonl,conversation_history/user_uploaded/**,scratch/**,*.xlsx,*.csv,*.pdf,*.png,*.jpg,repomix-output.*
```

## Multi-Agent Handoff Workflow

### 1. Capture Conversation Context (Recommended for Handoff)
Before packing, write a concise handoff summary file (e.g., `HANDOFF_CONTEXT.md`
or `<artifactDir>/scratch/HANDOFF_CONTEXT.md`) covering:
- Current goal and completed milestones
- Key architectural decisions & domain invariants (e.g., masked store stock `0` vs `1`,
  Payment Center `TotalAmount` extraction, DAB `Kode Mapping` -> `fairDabPromoId`)
- Active constraints (e.g., never `git push` / `clasp push` without explicit user command)
- Exact next steps for the receiving agent

Pass this file to Repomix via `--instruction-file-path` so it appears cleanly at the
top/instruction section of the bundle.

### 2. Run Repomix

**Full Project Bundle (XML — recommended for multi-agent consumption):**
```powershell
npx --yes repomix --style xml --output repomix-output.xml `
  --ignore "ApiSecrets.gs,local_secrets.py,.worker.env,.clasprc.json,bridge_config.json,conversation_history/transcript*.jsonl,conversation_history/user_uploaded/**,scratch/**,*.xlsx,*.csv,*.pdf,*.png,*.jpg,repomix-output.*"
```

**Compressed Bundle (when token budget is tight):**
Add `--compress` (Tree-sitter signature extraction) to cut token count significantly:
```powershell
npx --yes repomix --style xml --compress --output repomix-output.xml `
  --instruction-file-path "HANDOFF_CONTEXT.md" `
  --ignore "ApiSecrets.gs,local_secrets.py,.worker.env,.clasprc.json,bridge_config.json,conversation_history/transcript*.jsonl,conversation_history/user_uploaded/**,scratch/**,*.xlsx,*.csv,*.pdf,*.png,*.jpg,repomix-output.*"
```

**Scoped Slice for Specialized Subagents / Swarm Workers:**
Use `--include` to pack only the relevant subsystem:
- Apps Script only: `--include "*.gs,appsscript.json"`
- Python Worker & Cloudflare Queue only: `--include "*.py,install_ubuntu_worker.sh,wrangler.toml,cloudflare_worker/**"`
- Promo Calculation Engine only: `--include "Models.gs,DataLoader.gs,*Service.gs,ResultSheetBuilder.gs,Main.gs"`

### 3. Validate the Bundle
After running `repomix`, verify:
1. Command exited with code `0` and security check reported **0 suspicious files**.
2. Inspect the Repomix summary (`Total Files`, `Total Tokens`, top largest files) to ensure
   no secret files or oversized raw transcripts/binaries were included.
3. Share the output path (or attach it to the receiving agent's prompt/brief).
