// Relay leak paths: leaks that must pass through some node twice, such as a
// supervisor that hands work out and gets it back, or shared memory an agent
// reads and then writes again. TRAIL never reuses a FLOW edge but may revisit
// a node. Only source/sink pairs with no simple (ACYCLIC) leak path are kept,
// one shortest trail per pair, so nothing is counted twice.
MATCH p = TRAIL (s:Source)-[:FLOW]->{1,8}(x:Sink)
WHERE none(r IN relationships(p) WHERE r.gated OR r.cut)
  AND any(a IN nodes(p) WHERE a:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(a) WHERE NOT f.cut })
WITH s, x, p ORDER BY length(p), [r IN relationships(p) | r.id]
WITH s, x, collect(p)[0] AS p
WHERE NOT EXISTS {
  MATCH q = ACYCLIC (s)-[:FLOW]->{1,8}(x)
  WHERE none(r IN relationships(q) WHERE r.gated OR r.cut)
    AND any(a IN nodes(q) WHERE a:Agent
            AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(a) WHERE NOT f.cut })
}
RETURN [n IN nodes(p) | n.id] AS nodes,
       [r IN relationships(p) | r.id] AS flows,
       [n IN nodes(p) WHERE n:Agent | n.id] AS agents,
       [n IN nodes(p) WHERE n:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(n) WHERE NOT f.cut } | n.id] AS private_agents,
       [n IN nodes(p) WHERE n:Agent AND n.trifecta | n.id] AS trifecta_agents,
       s.id AS source, x.id AS sink, length(p) AS hops
ORDER BY hops, source, sink
