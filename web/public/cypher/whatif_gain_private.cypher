// Read-only what-if: agent $agent gains access to private data.
// Each route below runs from untrusted content to an external sink through
// $agent and is not a leak today only because no agent on it holds private data.
MATCH p = ACYCLIC (s:Source)-[:FLOW]->{1,8}(x:Sink)
WHERE any(n IN nodes(p) WHERE n:Agent AND n.id = $agent)
  AND none(r IN relationships(p) WHERE r.gated OR r.cut)
  AND none(n IN nodes(p) WHERE n:Agent
           AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(n) WHERE NOT f.cut })
RETURN [n IN nodes(p) | n.id] AS route, s.id AS source, x.id AS sink, length(p) AS hops
ORDER BY hops, source, sink
