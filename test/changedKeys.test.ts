import { strict as assert } from 'node:assert';
import type { DocumentSymbol } from 'vscode';
import { changedKeys } from '../src/node/changedKeys';

describe('Changed YAML keys', () => {
  it('keeps the parent path and excludes context and deletions', async () => {
    const symbols = [
      {
        name: 'server',
        selectionRange: { start: { line: 0 } },
        children: [{ name: 'port', selectionRange: { start: { line: 1 } } }],
      },
    ] as unknown as DocumentSymbol[];
    const entries = await changedKeys('@@ -1,2 +1,2 @@\n server:\n-  port: 80\n+  port: 443', symbols);
    assert.deepEqual(
      entries.map((entry) => entry.label),
      ['server > port']
    );
    assert.deepEqual(await changedKeys('@@ -1 +0,0 @@\n-server:', symbols), []);
  });
});
