// Read-only what-if: agent $agent starts reading untrusted content
// (a web fetch, an inbox, a ticket queue). Each route below would carry an
// injection from $agent past private data to an external sink.
MATCH p = ACYCLIC (start:Agent {id: $agent})-[:FLOW]->{1,7}(x:Sink)
WHERE none(r IN relationships(p) WHERE r.gated OR r.cut)
  AND any(n IN nodes(p) WHERE n:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(n) WHERE NOT f.cut })
RETURN [n IN nodes(p) | n.id] AS route, x.id AS sink, length(p) AS hops
ORDER BY hops, sink
