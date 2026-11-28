// Explain one leak path step by step: each FLOW edge in order, the tool it
// goes through, and the capability labels behind it with who set them.
UNWIND range(0, size($flows) - 1) AS i
MATCH (a)-[f:FLOW {id: $flows[i]}]->(b)
OPTIONAL MATCH (t:Tool {id: f.tool})-[hc:HAS_CAPABILITY {final: true}]->(c:Capability)
WITH i, a, f, b, t,
     collect(CASE WHEN c IS NULL THEN null
                  ELSE {capability: c.name, labeled_by: hc.labeled_by,
                        confidence: hc.confidence, evidence: hc.evidence} END) AS labels
RETURN i AS step, f.kind AS kind, f.tool AS tool,
       a.id AS from, labels(a)[0] AS from_kind, coalesce(a.name, a.id) AS from_name,
       b.id AS to, labels(b)[0] AS to_kind, coalesce(b.name, b.id) AS to_name,
       t.description AS tool_description, labels
ORDER BY step
