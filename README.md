# Helper limits for Paseo

In [Paseo](https://paseo.sh), one agent can start other agents, and those can start more. Costs run away.
This plugin gives you two settings, each with an off state:

- how many live helpers one agent may have, default 5
- how deep helpers may nest, where 1 means helpers may not start helpers of their own, default 2

Live means not archived, so a finished helper counts until it is archived. When an agent crosses a
limit, the plugin archives the helper it just started and sends the starting agent one plain sentence
naming the limit and what to do. The sentence is queued behind whatever turn the agent is running, so
a refusal never interrupts the agent's own work. If archiving fails, the sentence says the helper is
still running and asks the agent not to start a copy.

Change both settings in Paseo's own Settings, under Helper limits.

## How it reads

- The stored settings are read to the end before the plugin judges anything, so a saved choice is
  never overridden by the defaults, not even for a moment. Broken stored values fall back to the
  defaults and the reason is logged.
- Counting asks the daemon only for that parent's live helpers, background ones included, page by
  page in a stable order. The daemon's own list is the only tally: an archived helper leaves it at
  once, and a helper deleted outright, which no hook reports, leaves it at once too.
- Depth is read live, one ancestor at a time, and the walk stops as soon as the limit can decide.
  A detached agent has no parent label, so it counts as top level from the moment it is detached.
- Each limit reads only what it needs; with both limits off the plugin reads nothing at all.

## Limits

- Paseo tells a plugin who started an agent only after the agent is created, so the plugin cannot
  refuse at creation. A helper that crosses a line lives for a second or two before it is archived.
- The plugin never archives an agent you start by hand, a scheduled agent, or any agent that existed
  before it was switched on. It only judges helpers that agents start while it runs.
- Two helpers started at the same moment are judged one at a time: with one place left, one is
  allowed and only the other is archived.
- The notice is queued with the send option `activeTurnBehavior: "queue"`, so it waits for the
  agent's running turn to end. A plain send would interrupt the turn. In practice an agent that
  starts several helpers too many in one turn hears about them only after that turn; each extra
  helper is still archived at once. If the send itself fails, the agent gets no notice and the log
  says so.
- Archiving a helper also archives the helpers it started in the same workspace; helpers in another
  workspace or with an open tab are detached instead.
- If the daemon cannot be read while a helper is judged, the helper is left running and one line in
  the log says it could not be judged.
- The SDK archive call has no force option. In a trial against a running Paseo, the daemon still
  archived a helper that was busy with its first turn: it cancels the running turn itself, so no
  separate cancel is needed. If a daemon or provider ever refuses, the parent is told the helper is
  still running.
- A helper whose parent lives on another Paseo host is treated as depth 1, because this plugin sees
  only its own host's agents.
- The plugin was proven in a live, isolated Paseo 0.22.4 daemon, and requires that version. Its
  settings screen was exercised in a running Paseo web client: defaults, a saved change, a limit
  switched off and on, and a change made from a second window all showed correctly.

## Development

```sh
npm install
npm run typecheck
npm test
```

Install locally with `paseo plugin install <this directory>`. Not affiliated with Paseo. MIT licence.
