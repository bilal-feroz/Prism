// The worker owns the Relate engine (WebAssembly). The page posts
// {id, op, ...} and gets back {id, result} or {id, error}.
//
// op "init"    load the engine from `base` (the page's public/relate/ URL)
// op "run"     one statement -> envelope
// op "script"  a ;-separated script -> envelopes (stops at the first error)
// op "reset"   drop the store and open a new empty one

let relate = null;
let db = null;

async function init(base) {
  relate = await import(/* @vite-ignore */ new URL('relate.js', base).href);
  await relate.default({ module_or_path: new URL('relate_bg.wasm', base).href });
  db = new relate.RelateDb();
  const v = JSON.parse(
    db.execute("CALL dbms.components() YIELD name, versions WHERE name = 'Relate' RETURN versions[0] AS v"),
  );
  return { version: v.rows?.[0]?.v ?? 'unknown' };
}

function run(statement, params) {
  const env = JSON.parse(db.execute(statement, params ? JSON.stringify(params) : null));
  if (env.error) throw new Error(env.error);
  return env;
}

function script(text, params) {
  const envs = db.executeScript(text, params ? JSON.stringify(params) : null).map((t) => JSON.parse(t));
  const bad = envs.find((e) => e.error);
  if (bad) throw new Error(bad.error);
  return envs;
}

self.onmessage = async (event) => {
  const { id, op } = event.data;
  try {
    let result;
    if (op === 'init') result = await init(event.data.base);
    else if (op === 'run') result = run(event.data.statement, event.data.params);
    else if (op === 'script') result = script(event.data.script, event.data.params);
    else if (op === 'reset') {
      db.reset();
      result = true;
    } else throw new Error(`unknown op ${op}`);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
