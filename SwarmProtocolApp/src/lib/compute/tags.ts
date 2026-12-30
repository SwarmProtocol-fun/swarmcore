/** Cloud tags on machines we manage. Machines created under the old name keep "agent-guild:*" tags. */
export type ManagedTag = "managed" | "nic" | "nsg" | "ip" | "delete-with-vm";

export function managedTag(tags: Record<string, string> | undefined, name: ManagedTag): string | undefined {
  return tags?.[`swarm:${name}`] ?? tags?.[`agent-guild:${name}`];
}
