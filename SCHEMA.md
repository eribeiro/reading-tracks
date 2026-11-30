# Schema reference

Current schema version: **5** (`config.yaml`'s `schema_version`). All four files are plain YAML, hand-edited, and meant to stay diffable — please don't run a YAML formatter that reorders keys or changes quoting style across a whole file in a content PR.

## `config.yaml`

| Field | Type | Required | Description |
|---|---|---|---|
| `schema_version` | int | yes | Must be `5` for this version of `app.js`/`scripts/validate.py`. |
| `site.title` | string | yes | Shown in the header `<h1>`, the `<title>`, and injected via JS on load. |
| `site.tagline` | string | yes | Shown under the title and as the meta description. |
| `site.author_name` | string | yes | Text of the "Created by ..." link. |
| `site.author_url` | string | yes | Href of that link. |
| `site.footer` | string | yes | Footer text. |
| `areas` | list of strings | yes | The fixed set of area chips shown in the filter bar. Every paper's `areas` list must only use values from here — `scripts/validate.py` enforces this. |
| `eras` | mapping | yes | Keys are era ids (kebab-case, used internally only). Each value has `label` (display string), and optional `start`/`end` (inclusive year bounds; omit one side to leave it open-ended). Ranges should be contiguous and non-overlapping — the validator warns/errors otherwise. `decade`/`era` are **derived from a paper's `year`** at render time (see `app.js`'s `eraOf`/`decadeOf`); they are not stored per paper. |

## `data/papers.yaml`

Top-level keys: `metadata` (currently just a free-text `notes` string, informational only), `lineages` (see below), `papers` (the list).

Each entry in `papers`:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | Unique, stable, `kebab-case-year` by convention. |
| `title` | string | yes | Quote it in YAML if it contains a colon. |
| `year` | int | yes | Drives the Year/Decade/Era filters (decade/era are derived, not stored). |
| `authors` | list of strings | no | Full names, in paper order. |
| `venue` | string | yes | Short form (e.g. `SOSP`, `VLDB`, `arXiv`) — this is what the Venue filter dropdown is built from. Doesn't need to match `data/venues.yaml` exactly (see below). |
| `areas` | list of strings | no | Must be a subset of `config.yaml`'s `areas`. |
| `tags` | list of strings | no | Free-form keywords, drive the Tag filter. |
| `type` | string | no | What kind of reading this is — free-form (this dataset uses `foundational`/`classic`/`essential`/`current`); drives the Type filter dropdown, which is populated dynamically from whatever values are actually in use. |
| `lineages` | list of strings | no | Keys into the top-level `lineages` map — which reading tracks this paper belongs to. |
| `why_read` | string | yes | One sentence, spoiler-free. |
| `difficulty` | string | no | Free-form (this dataset uses `introductory`/`intermediate`/`advanced`); shown as a badge on the card, not currently filterable. |
| `reading_time_minutes` | int | no | Shown as a badge. |
| `links.paper` | string (URL) | no | The `links` key itself must be present (`links: {}` if empty) — `scripts/validate.py` checks this — but `links.paper` is optional and, if present, must be a syntactically valid `http(s)` URL. |
| `thumbnail` | string (path) | no | A figure extracted from the paper, shown on the paper card. Must be `assets/thumbnails/<paper-id>.webp` (or `.jpg`/`.png`), and the file must exist — `scripts/validate.py` checks both. Generate it with `scripts/thumbnails.py`. |
| `predecessors` / `successors` | list of paper ids | no | Conceptual reading-order hints, not a formal citation graph. Both must reference real paper ids. |

**`lineages`** (top-level, sibling of `papers`): a mapping of lineage-key → list of paper ids, many-to-many. A lineage key used in a paper's own `lineages:` list must exist here, and every id inside a lineage's list must be a real paper id — both directions are checked by the validator.

## `data/researchers.yaml`

Top-level key: `researchers` (a list).

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | Unique, stable. |
| `name` | string | yes | Display name; clicking it in the UI filters Papers to this researcher. |
| `areas` | list of strings | no | Subset of `config.yaml`'s `areas`. |
| `topics` | list of strings | no | Free-form, shown under the name. |
| `paper_ids` | list of paper ids | no | The papers this researcher is associated with — this is what actually drives the click-through filter, not name-matching against `authors`. Every id must be a real paper id. |

## `data/venues.yaml`

Top-level key: `venues` (a list).

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | Short, lowercase, hyphenated (e.g. `usenix-atc`). **This is what the Venues-tab click-through matches against papers' `venue` strings** (case-insensitively, hyphens treated as spaces) — not the `name` field, which is usually the full descriptive name and rarely matches a paper's short `venue` string verbatim. |
| `name` | string | yes | Full descriptive name, shown in the Venues tab. |
| `organization` | string | no | e.g. `ACM`, `USENIX`, `IEEE`. |
| `areas` | list of strings | no | Subset of `config.yaml`'s `areas`. |
| `tier` | string | no | Free-form (e.g. `flagship`, `major`). |

`data/venues.yaml` is a curated highlights list, not required to be exhaustive — plenty of real, valid paper venues (a specific journal, a PhD thesis, a one-off workshop) legitimately have no entry here. `scripts/validate.py` warns (doesn't error) when a paper's venue has no matching id.

## `data/relations.yaml`

This file is optional. Its top-level key is `relations`, a list. Each entry annotates the reading-order edge `from` → `to`, which may already exist through `predecessors`/`successors`, or adds a new one. The type and note are the curator's judgment. Nothing generates them.

| Field | Type | Required | Notes |
|---|---|---|---|
| `from` | paper id | yes | The earlier or referenced paper. |
| `to` | paper id | yes | The paper being characterized. Read an entry as "`to` *type* `from`". |
| `type` | string | yes | One of the types below. The list lives in `scripts/catalog_io.py`'s `RELATION_TYPES`. |
| `note` | string | no | One line, at most 120 characters after whitespace is collapsed. |
| `order` | bool | no | Defaults to `true`, meaning read `from` before `to`. `false` marks a tension-only link that isn't a prerequisite. It isn't allowed on an edge that `papers.yaml` already declares. |

| `type` | Meaning ("`to` … `from`") |
|---|---|
| `builds_on` | extends `from`'s idea |
| `simplifies` | presents the same idea, explained or built more simply |
| `supersedes` | replaces `from` in practice |
| `refines` | narrows or corrects `from`'s claim (e.g. PACELC refines CAP) |
| `contradicts` | argues against `from`'s position |

`scripts/validate.py` checks that:
- both ids exist and differ,
- `type` is one of the five, and the note is at most 120 characters,
- `order` is a boolean, and there are no unknown fields or duplicate `from`/`to` pairs,
- the reading-order graph has no cycles. That graph is `predecessors`/`successors` plus every `order: true` relation.

## Generated exports

`scripts/export.py` writes two derived files. Don't edit them by hand.

- **`data/edges.json`** has `format_version` (currently `2`), `schema_version`, `counts` (including a per-relation tally), and:
  - `nodes`: the papers, with `id`, `title`, `year`, `authors`, `venue`, `areas`, `tags`, `type`, `difficulty`, `reading_time_minutes`, `lineages`, `why_read`, and `url` (from `links.paper`). Empty fields are left out.
  - `edges`: `{from, to, relation, order, note?, declared_in}`. This is the union of every paper's `predecessors` (x → paper) and `successors` (paper → x), deduplicated, merged with `data/relations.yaml`.
    - `relation` is `read_before` for untyped edges, or the curated type.
    - `order` is `false` only for tension-only relations.
    - `declared_in` lists the sources (`predecessors`, `successors`, `relations`).
  - `tracks`: `{id, label, papers}` for each lineage. `papers` lists membership, not a reading order.
- **`llms.txt`** follows the [llms.txt](https://llmstxt.org/) convention: a summary, links to the data files, and each track's papers by year with their `why_read`. Absolute links use `--base-url`, which defaults to `https://eribeiro.github.io/reading-tracks/`.

`llms.txt` also gets a "Curated relations" section, one sentence per typed edge (for example, "Raft … simplifies Viewstamped Replication …").

`python3 scripts/export.py --check` exits non-zero when either file is out of date.
