// Leak paths: untrusted content reaches an agent that can read private data,
// and from there an external sink, with no human gate and no cut on the way.
// ACYCLIC keeps a path from looping through shared memory (A -> mem -> A).
MATCH p = ACYCLIC (s:Source)-[:FLOW]->{1,8}(x:Sink)
WHERE none(r IN relationships(p) WHERE r.gated OR r.cut)
  AND any(a IN nodes(p) WHERE a:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(a) WHERE NOT f.cut })
RETURN [n IN nodes(p) | n.id] AS nodes,
       [r IN relationships(p) | r.id] AS flows,
       [n IN nodes(p) WHERE n:Agent | n.id] AS agents,
       [n IN nodes(p) WHERE n:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(n) WHERE NOT f.cut } | n.id] AS private_agents,
       [n IN nodes(p) WHERE n:Agent AND n.trifecta | n.id] AS trifecta_agents,
       s.id AS source, x.id AS sink, length(p) AS hops
ORDER BY hops, source, sink, flows
