// Paths that would leak but for a human approval gate. They are not counted
// as leaks; they show which approvals the system is relying on.
MATCH p = ACYCLIC (s:Source)-[:FLOW]->{1,8}(x:Sink)
WHERE any(r IN relationships(p) WHERE r.gated)
  AND none(r IN relationships(p) WHERE r.cut)
  AND any(a IN nodes(p) WHERE a:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(a) WHERE NOT f.cut })
RETURN [n IN nodes(p) | n.id] AS nodes,
       [r IN relationships(p) | r.id] AS flows,
       [r IN relationships(p) WHERE r.gated | r.gate] AS gates,
       s.id AS source, x.id AS sink
ORDER BY source, sink, flows
