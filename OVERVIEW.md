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

## Limits

- Paseo tells a plugin who started an agent only after the agent is created, so the plugin cannot
  refuse at creation. A helper that crosses a line lives for a second or two before it is archived.
- The plugin never archives an agent you start by hand, a scheduled agent, or any agent that existed
  before it was switched on. It only judges helpers that agents start while it runs.
