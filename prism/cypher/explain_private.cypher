// The private data an agent on a leak path can read, with the label behind it.
MATCH (d:DataStore)-[f:FLOW]->(a:Agent {id: $agent})
WHERE NOT f.cut
OPTIONAL MATCH (t:Tool {id: f.tool})-[hc:HAS_CAPABILITY {final: true}]->(:Capability {name: 'private'})
WITH f, t, collect({labeled_by: hc.labeled_by, confidence: hc.confidence, evidence: hc.evidence}) AS labels
RETURN f.id AS flow, f.tool AS tool, t.description AS tool_description, labels
ORDER BY tool
