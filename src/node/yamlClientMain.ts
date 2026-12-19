/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { commands, extensions, window, Selection } from 'vscode';
import { changedKeys } from './changedKeys';
import type { ExtensionContext, DocumentSymbol, Uri } from 'vscode';
import type { LanguageClientConstructor, RuntimeEnvironment } from '../extension';
import { startClient } from '../extension';
import type { ServerOptions, LanguageClientOptions } from 'vscode-languageclient/node';
import { TransportKind, LanguageClient } from 'vscode-languageclient/node';

import type { SchemaExtensionAPI } from '../schema-extension-api';

import { getRedHatService } from '@redhat-developer/vscode-redhat-telemetry';
import { JSONSchemaCache } from '../json-schema-cache';

export { deactivate } from '../extension';

// this method is called when vs code is activated
export async function activate(context: ExtensionContext): Promise<SchemaExtensionAPI> {
  context.subscriptions.push(commands.registerCommand('yaml.showChangedKeys', showChangedKeys));
  // Create Telemetry Service
  const telemetry = await (await getRedHatService(context)).getTelemetryService();

  let serverModule: string;
  if (startedFromSources()) {
    serverModule = context.asAbsolutePath('../yaml-language-server/out/src/server.js');
  } else {
    // The YAML language server is implemented in node
    serverModule = context.asAbsolutePath('./dist/languageserver.js');
  }

  // The debug options for the server
  const debugOptions = { execArgv: ['--nolazy', '--inspect=6009'] };

  // If the extension is launched in debug mode then the debug server options are used
  // Otherwise the run options are used
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: { module: serverModule, transport: TransportKind.ipc, options: debugOptions },
  };

  const newLanguageClient: LanguageClientConstructor = (id: string, name: string, clientOptions: LanguageClientOptions) => {
    return new LanguageClient(id, name, serverOptions, clientOptions);
  };

  const runtime: RuntimeEnvironment = {
    telemetry,
    schemaCache: new JSONSchemaCache(context.globalStorageUri.fsPath, context.globalState),
  };

  return startClient(context, newLanguageClient, runtime);
}

function startedFromSources(): boolean {
  return process.env['DEBUG_VSCODE_YAML'] === 'true';
}

interface GitExtension {
  getAPI(version: 1): { getRepository(uri: Uri): { diffWithHEAD(path: string): Promise<string> } | null };
}

async function showChangedKeys(): Promise<void> {
  const editor = window.activeTextEditor;
  if (!editor) return;
  const { document } = editor;
  const { version, uri } = document;
  if (document.isDirty || uri.scheme !== 'file') {
    void window.showInformationMessage('Save a YAML file to browse changed keys.');
    return;
  }
  try {
    const git = await extensions.getExtension<GitExtension>('vscode.git')?.activate();
    const repo = git?.getAPI(1).getRepository(uri);
    if (!repo) {
      void window.showInformationMessage('Open a YAML file in a Git repository.');
      return;
    }
    const [patch, symbols] = await Promise.all([
      repo.diffWithHEAD(uri.fsPath),
      commands.executeCommand<DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', uri),
    ]);
    const items = await changedKeys(patch, symbols ?? []);
    if (document.version !== version || editor !== window.activeTextEditor) return;
    if (!items.length) {
      void window.showInformationMessage('No YAML key lines changed since HEAD.');
      return;
    }
    const item = await window.showQuickPick(items, { placeHolder: 'Go to a changed YAML key' });
    if (!item || document.version !== version || editor !== window.activeTextEditor) return;
    editor.selection = new Selection(item.range.start, item.range.end);
    editor.revealRange(item.range);
  } catch {
    void window.showWarningMessage('Could not load the YAML outline or compare the file with HEAD.');
  }
}
