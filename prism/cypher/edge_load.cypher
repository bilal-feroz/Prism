// How many leak paths run through each FLOW edge: the candidates for a cut.
// Same filter as leak_paths.cypher. The top edge is where a fix pays off most.
MATCH p = ACYCLIC (s:Source)-[:FLOW]->{1,8}(x:Sink)
WHERE none(r IN relationships(p) WHERE r.gated OR r.cut)
  AND any(a IN nodes(p) WHERE a:Agent
          AND EXISTS { MATCH (:DataStore)-[f:FLOW]->(a) WHERE NOT f.cut })
UNWIND relationships(p) AS r
RETURN r.id AS flow, r.kind AS kind, r.tool AS tool,
       startNode(r).id AS from, endNode(r).id AS to,
       r.cut_cost AS cut_cost, count(*) AS paths_through
ORDER BY paths_through DESC, cut_cost ASC, flow
LIMIT 10
