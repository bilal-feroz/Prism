// Prism graph schema: keys for every node kind, and the two search indexes
// the tool classifier uses (full-text over tool text, vectors over exemplars).
CREATE CONSTRAINT agent_id IF NOT EXISTS FOR (n:Agent) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT server_id IF NOT EXISTS FOR (n:MCPServer) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT tool_id IF NOT EXISTS FOR (n:Tool) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT memory_id IF NOT EXISTS FOR (n:Memory) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT gate_id IF NOT EXISTS FOR (n:Gate) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT capability_name IF NOT EXISTS FOR (n:Capability) REQUIRE n.name IS UNIQUE;
CREATE CONSTRAINT exemplar_id IF NOT EXISTS FOR (n:Exemplar) REQUIRE n.id IS UNIQUE;
CREATE FULLTEXT INDEX tool_text IF NOT EXISTS FOR (t:Tool) ON EACH [t.name_words, t.description];
CREATE VECTOR INDEX exemplar_embedding IF NOT EXISTS FOR (e:Exemplar) ON (e.embedding)
  OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}};
CREATE (:Capability {name: 'untrusted', colour: 'red', meaning: 'Exposure to untrusted content'});
CREATE (:Capability {name: 'private', colour: 'blue', meaning: 'Access to private data'});
CREATE (:Capability {name: 'external', colour: 'green', meaning: 'Ability to communicate externally'})
