# Demo video script (about 1 min 50 s)

Record at 1920×1080. Two windows: a terminal in the repo, and the live demo
(https://bilal-feroz.github.io/Prism/) or `npm run dev`. Lines in quotes are
voice-over; the rest is what is on screen.

---

**0:00–0:15 · The problem**
On screen: the 3D view of `support-desk`, slowly swaying.

"An AI agent with untrusted input, private data and a way to send data out can be turned against you by a prompt injection. That's the lethal trifecta, and everyone checks for it one agent at a time. Look at this support crew: no agent has all three."

Hover over the four crystals: magenta intake, yellow researcher, blue analyst, green notifier.

**0:15–0:35 · The finding**
"The chain does. Prism builds the system as a Relate graph from the MCP configs and finds 24 leak paths. The per-agent check flags zero."

Point at the counter "24 · per-agent check flags 0 of 4 agents". Click path #2. The rest dims.

"Untrusted email reaches intake, which hands off to the analyst with CRM data, which hands off to the notifier, which posts to Slack. Every step, and who labelled each tool, comes from Relate, running in this tab as WebAssembly."

**0:35–0:50 · Inject**
Click **Inject**. Red pulses travel the pipes, turn magenta at the analyst, flash white at Slack.

"Where untrusted, private and outbound meet, the light turns white."

**0:50–1:05 · The fix**
Open the **Fix** tab, then click **Apply Fix**. Pipes shatter, gate rings appear, the counter falls to a green 0.

"Prism computes the minimum cut: two changes, a human approval on one handoff and an allowlist on one fetch. It applies them inside a Relate transaction, re-runs the query: 24 to 0."

**1:05–1:20 · Add a server**
Click **Reset**, then **Add Server**: github, give it to analyst. New pedestals rise; the analyst crystal turns white.

"Give the analyst the GitHub server and it holds all three by itself: 24 becomes 76."

**1:20–1:40 · CI and agents**
Switch to the terminal.

```bash
prism whatif scenarios/support-desk --agent analyst --add-server github
prism check scenarios/support-desk --against stores/support-desk-fixed.rl
```

"The same check runs before you merge. Each system is one Relate file in the repo, the approved posture. A pull request that adds leak paths fails, with the change that caused it and the fix. Coding agents can ask the same question over Relate's MCP server."

**1:40–1:50 · Close**
Back to the 3D view.

"On 34 multi-agent systems based on CrewAI and LangGraph examples, a per-agent check found 2 of 15 leaky ones. Prism found 15. No single agent has all three. The chain does."
