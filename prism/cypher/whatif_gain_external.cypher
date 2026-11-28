// Read-only what-if: agent $agent gains a tool that sends data out.
// Each route below would end in a leak, because untrusted content already
// reaches $agent through an agent that holds private data.
MATCH p = ACYCLIC (s:Source)-[:FLOW]->{1,7}(target:Agent {id: $agent})
WHERE none(r IN relationships(p) WHERE r.gated OR r.cut)
  AND any(n IN nodes(p) WHERE n:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(n) WHERE NOT f.cut })
RETURN [n IN nodes(p) | n.id] AS route, s.id AS source, length(p) AS hops
ORDER BY hops, source
