/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import { getDocUri, activate, TestMemento } from './helper';
import * as assert from 'assert';
import * as path from 'path';
import * as sinon from 'sinon';
import fs from 'fs-extra';
import * as requests from 'request-light';
import { ResponseError } from 'vscode-languageclient';
import { JSONSchemaCache } from '../src/json-schema-cache';
import { getJsonSchemaContent } from '../src/json-schema-content-provider';

describe('Tests for JSON Schema content provider', () => {
  const SCHEMA = 'myschema';
  const schemaJSON = JSON.stringify({
    type: 'object',
    properties: {
      version: {
        type: 'string',
        description: 'A stringy string string',
        enum: ['test'],
      },
    },
  });

  describe('HTTP cache', () => {
    const sandbox = sinon.createSandbox();
    const schemaUri = 'https://example.com/schema.json';
    let cache: JSONSchemaCache;
    let xhrStub: sinon.SinonStub;
    let pathExistsStub: sinon.SinonStub;
    let readFileStub: sinon.SinonStub;

    beforeEach(() => {
      const storagePath = path.join(__dirname, 'schema-storage');
      const schemaPath = path.join(storagePath, 'schemas_cache', 'schema.json');
      const memento = sandbox.stub(new TestMemento());
      memento.get.returns({ [schemaUri]: { eTag: 'persisted-etag', schemaPath } });
      memento.update.resolves();
      sandbox.stub(fs, 'ensureDir').resolves();
      const readdirStub: sinon.SinonStub = sandbox.stub(fs, 'readdir');
      readdirStub.resolves(['schema.json']);
      pathExistsStub = sandbox.stub(fs, 'pathExists').resolves(true);
      readFileStub = sandbox.stub(fs, 'readFile');
      readFileStub.resolves(schemaJSON);
      xhrStub = sandbox.stub(requests, 'xhr');
      cache = new JSONSchemaCache(storagePath, memento);
    });

    afterEach(() => {
      sandbox.restore();
    });

    it('should send persisted ETags on concurrent first requests and reuse unchanged content', async () => {
      xhrStub.rejects({ status: 304 });
      const content = await Promise.all([getJsonSchemaContent(schemaUri, cache), getJsonSchemaContent(schemaUri, cache)]);
      assert.deepStrictEqual(content, [schemaJSON, schemaJSON]);
      for (const call of xhrStub.getCalls()) {
        assert.strictEqual(call.args[0].headers['If-None-Match'], 'persisted-etag');
      }
      sinon.assert.calledTwice(xhrStub);
    });

    it('should return persisted content when the first request is offline', async () => {
      xhrStub.rejects({ status: 0, responseText: 'offline' });
      assert.strictEqual(await getJsonSchemaContent(schemaUri, cache), schemaJSON);
    });

    it('should return empty cached content rather than reject', async () => {
      xhrStub.rejects({ status: 0, responseText: 'offline' });
      readFileStub.resolves('');
      assert.strictEqual(await getJsonSchemaContent(schemaUri, cache), '');
    });

    it('should preserve the request error when the cached file disappears', async () => {
      await cache.getSchema(schemaUri);
      xhrStub.rejects({ status: 0, responseText: 'offline' });
      pathExistsStub.resolves(false);
      await assert.rejects(getJsonSchemaContent(schemaUri, cache), (error) => {
        return error instanceof ResponseError && error.code === 0 && error.message === 'offline';
      });
    });

    it('should preserve the request error when no persisted cache exists', async () => {
      xhrStub.rejects({ status: 404, responseText: 'not found' });
      const memento = sandbox.stub(new TestMemento());
      memento.get.returns({});
      memento.update.resolves();
      cache = new JSONSchemaCache(path.join(__dirname, 'empty-storage'), memento);
      await assert.rejects(getJsonSchemaContent(schemaUri, cache), (error) => {
        return error instanceof ResponseError && error.code === 404 && error.message === 'not found';
      });
    });
  });

  function onRequestSchema1URI(resource: string): string | undefined {
    if (resource.endsWith('completion.yaml') || resource.endsWith('basic.yaml')) {
      return `${SCHEMA}://schema/porter`;
    }
    return undefined;
  }

  function onRequestSchema1Content(): string | undefined {
    return schemaJSON;
  }

  it('should handle "json-schema" url', async () => {
    const docUri = getDocUri('completion/completion.yaml');
    const client = await activate(docUri);
    client._customSchemaContributors = {};
    client.registerContributor(SCHEMA, onRequestSchema1URI, onRequestSchema1Content);
    const customUri = vscode.Uri.parse(`json-schema://some/url/schema.json#${SCHEMA}://some/path/schema.json`);
    const doc = await vscode.workspace.openTextDocument(customUri);
    const editor = await vscode.window.showTextDocument(doc);
    assert.strictEqual(editor.document.getText(), JSON.stringify(JSON.parse(schemaJSON), null, 2));
    client._customSchemaContributors = {};
  });
});
