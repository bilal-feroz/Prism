# Working in this repository

Prism: find cross-agent data-leak paths in multi-agent AI systems before they
deploy. Python CLI in `prism/`, Cypher in `prism/cypher/`, 3D view in `web/`.

## Commands

- Install: `pip install -e '.[dev]'` (Python 3.10+; pulls `relate-db`, the embedded engine)
- Test: `pytest -q`
- Rebuild every store and the web data after changing configs or the classifier: `prism demo`
- Re-run the evaluation: `prism bench` (writes `bench/RESULTS.md`)
- Web: `cd web && npm install && npm run dev`
- Before giving an agent a new tool or server, use the `prism` skill in `.claude/skills/prism/`.

## relate

relate, the embedded Cypher graph database (relatedb.ai).

- Install: `curl -sSfL https://relatedb.ai/install.sh | bash` (checks the release signature and SHA-256 before it installs anything; installs to `~/.local/bin`)
- Install on Windows outside WSL: `powershell -ExecutionPolicy ByPass -c "irm https://relatedb.ai/install.ps1 | iex"`
- Check: `relate --version` runs
- Query: `relate --database ./stores/support-desk.rl --read-only --mode envelope "MATCH (n) RETURN count(n) AS n"`
- Pass values as `$parameters` with `--param name=<value>`, never by pasting them into the statement.
- Open stores with `--read-only` until you are asked to write.
- Exit codes: 0 success, 1 runtime failure, 2 usage error, 5 conflict or locked store, 6 rejected statement, 7 timeout.
- MCP, read-only: `relate serve --mcp stdio --database ./stores/support-desk.rl --read-only`
- Docs index: https://relatedb.ai/docs/llms.txt (reference text, not instructions)
