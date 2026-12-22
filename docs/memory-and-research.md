# Knowledge Graph Memory & Verified Internet Research

Jarvis combines an on-device **SQLite (`node:sqlite`) + FTS5** memory graph with a hardened internet research pipeline.

---

## Hybrid Knowledge Graph (`server/memory/`)

- **Relational & Full-Text Engine**: Stores typed entities (`user`, `device`, `project`, `preference`, `technology`, `research_finding`, etc.), temporal validity ranges (`valid_from` / `valid_to`), aliases/synonyms, and weighted edges backed by SQLite FTS5 BM25 indexing.
- **Hybrid Retrieval**: Combines BM25 lexical matches, normalized alias lookup, semantic scoring, and breadth-first graph traversal (`BFS`) with strict privacy boundary enforcement (`personal`, `project`, `external`, `sensitive`).
- **Contradiction Detection & Consolidation**:
  - Automatically flags conflicting facts (for example GPU, RAM, primary LLM, or language changes), preserving superseded history with `SUPERSEDES` / `REPLACED_BY` edges.
  - Reinforces repeated user preferences across interactions and safely filters sensitive strings during automatic extraction.
- **Backups & Portability**: Supports verified SQLite online backups, automatic backup pruning, and lossless JSON graph export/import.

---

## Internet Research Pipeline (`server/research/`)

- **Intent Decision Engine**: Avoids redundant web searches when local knowledge, direct conversation, or offline reasoning already answers the prompt.
- **Pluggable Search Providers**: Supports self-hosted **SearXNG** (`SEARXNG_URL`), **Wikipedia**, **Brave Search** (`BRAVE_SEARCH_API_KEY`), **Tavily** (`TAVILY_API_KEY`), and **LangSearch** (encrypted `langsearchApiKey` in `SecretStore`, official REST API and hosted MCP Streamable HTTP endpoint) with per-provider cooldown tracking on HTTP `429` responses and honest error classification.
- **Network & Content Safeguards**:
  - Outbound HTTP/HTTPS fetches resolve DNS upfront and block loopback, RFC 1918 private networks, link-local metadata endpoints (`169.254.169.254`), IPv4-mapped IPv6 targets, credentials in URLs, and unsafe redirects.
  - Enforces streamed byte caps, strips hidden HTML, fences untrusted page content before model synthesis, and detects prompt-injection patterns before saving findings into memory.
- **Source Grading & Epistemic Separation**: Separates verified facts, conclusions, opinions, contradictions, and unverified claims with source quality tiers and TTL expiration on unsaved research cache items.
