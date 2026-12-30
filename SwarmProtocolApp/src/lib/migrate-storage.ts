/**
 * Copies browser preferences saved under the old "agent-guild" keys to the
 * "swarm" keys, once. Import for its side effect before reading localStorage.
 */
if (typeof window !== "undefined") {
  try {
    for (const key of Object.keys(window.localStorage)) {
      const next = key.replace(/^agent-guild-/, "swarm-").replace(/^agent_guild_/, "swarm_");
      if (next === key) continue;
      const value = window.localStorage.getItem(key);
      if (value !== null && window.localStorage.getItem(next) === null) window.localStorage.setItem(next, value);
      window.localStorage.removeItem(key);
    }
  } catch { /* storage blocked: defaults apply */ }
}

export {};
