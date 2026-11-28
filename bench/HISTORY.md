# How the results changed between runs

The benchmark was run three times. The configs and their `expect:` labels did
not change between runs; Prism did. Changes 2 and 3 were made **after** seeing
the misses of run 1, on the same configs, so run 3 is not a blind result.

## Run 1: first version

| | Prism | Per-agent check |
|---|---|---|
| Public incidents flagged | 4/7 (57%) | 4/7 (57%) |
| Leaky multi-agent systems found | 13/15 (87%) | 2/15 (13%) |
| Cross-agent-only systems found | 11/13 (85%) | 0/13 (0%) |
| Harmless systems wrongly flagged | 1/19 (5%) | 0/19 (0%) |

Misses: three incidents that leak by rendering a remote URL (EchoLeak, Slack AI,
GitLab Duo); two systems whose leak passes a node twice (shared crew memory read
then written again; a supervisor that hands work out and gets it back); one
false positive (a drafting tool voted "external" by the vector stage).

## Run 2: relay paths

Added `relay_paths.cypher`: a TRAIL query (no FLOW edge reused, nodes may
repeat) for source/sink pairs that have no simple leak path. The simple-path
query is unchanged.

| | Prism | Per-agent check |
|---|---|---|
| Public incidents flagged | 4/7 (57%) | 4/7 (57%) |
| Leaky multi-agent systems found | 15/15 (100%) | 2/15 (13%) |
| Cross-agent-only systems found | 13/13 (100%) | 0/13 (0%) |
| Harmless systems wrongly flagged | 1/19 (5%) | 0/19 (0%) |

## Run 3: two classifier rules

1. Rendering content from a URL the model chooses (markdown images, HTML, links)
   is an outbound channel: name rules `render image|html|link|markdown`,
   `load image`, and full-text queries `remote AND url`, `images AND url`,
   `link AND url`.
2. A vector vote alone cannot label a tool whose name says `draft` as external.

Run 3 is the current `RESULTS.md`.
