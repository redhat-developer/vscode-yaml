import type { DocumentSymbol, Range } from 'vscode';

export async function changedKeys(
  patch: string,
  symbols: DocumentSymbol[]
): Promise<{ label: string; description: string; range: Range }[]> {
  const { patchCoordinates } = await import(/* webpackMode: "eager" */ '@mattbusel/throng-review/coordinates');
  const added = new Set<number>();
  for (const row of patchCoordinates(patch)) {
    if (row.type === 'added') added.add(row.newLine - 1);
  }
  const items: { label: string; description: string; range: Range }[] = [];
  function visit(nodes: DocumentSymbol[], prefix: string): void {
    for (const node of nodes) {
      const range = node.selectionRange ?? node.range;
      const label = prefix + node.name;
      if (added.has(range.start.line)) {
        items.push({ label, description: 'Line ' + (range.start.line + 1), range });
      }
      if (node.children?.length) visit(node.children, label + ' > ');
    }
  }
  visit(symbols, '');
  return items;
}
