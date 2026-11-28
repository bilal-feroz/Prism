// Export the graph (without the classifier's exemplar set) as rows the
// browser replays into an in-memory Relate store: the WASM build cannot
// open a .rl file, so the .rl store is exported to this snapshot.
MATCH (n) WHERE NOT n:Exemplar
RETURN elementId(n) AS key, labels(n) AS labels, properties(n) AS props
ORDER BY key;
MATCH (a)-[r]->(b) WHERE NOT a:Exemplar AND NOT b:Exemplar
RETURN type(r) AS type, elementId(a) AS start, elementId(b) AS end, properties(r) AS props
ORDER BY start, end, type
