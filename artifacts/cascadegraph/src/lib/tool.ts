// Commands for the measuring tool that runs on the user's computer.
export const INSTALL = "brew install elusiveparadox/tap/cascadegraph-measure";

export function loginCommand(path: string, entry?: string | null): string {
  return `cascadegraph-measure login --server ${window.location.origin} --path '${path}'${entry ? ` --entry ${entry}` : ""}`;
}
