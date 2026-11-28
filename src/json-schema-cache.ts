/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs-extra';
import * as path from 'path';
import * as crypto from 'crypto';
import type { Memento } from 'vscode';
import { logToExtensionOutputChannel } from './extension';
import type { IJSONSchemaCache } from './json-schema-content-provider';

const CACHE_DIR = 'schemas_cache';
const CACHE_KEY = 'json-schema-key';

interface CacheEntry {
  eTag: string;
  schemaPath: string;
}

interface SchemaCache {
  [uri: string]: CacheEntry;
}

export class JSONSchemaCache implements IJSONSchemaCache {
  private readonly cachePath: string;
  private readonly cache: SchemaCache;

  private initialization: Promise<void> | undefined;

  constructor(
    globalStoragePath: string,
    private memento: Memento
  ) {
    this.cachePath = path.join(globalStoragePath, CACHE_DIR);
    this.cache = memento.get(CACHE_KEY, {});
  }

  private init(): Promise<void> {
    return (this.initialization ??= this.initialize());
  }

  private async initialize(): Promise<void> {
    await fs.ensureDir(this.cachePath);
    const cachedFiles = await fs.readdir(this.cachePath);
    // clean up memento if cached files was deleted from fs
    const cachedValues = cachedFiles.map((it) => path.join(this.cachePath, it));
    for (const key in this.cache) {
      if (Object.prototype.hasOwnProperty.call(this.cache, key)) {
        const cacheEntry = this.cache[key];
        if (!cachedValues.includes(cacheEntry.schemaPath)) {
          delete this.cache[key];
        }
      }
    }
    await this.memento.update(CACHE_KEY, this.cache);
  }

  private getCacheFilePath(uri: string): string {
    const hash = crypto.createHash('MD5');
    hash.update(uri);
    const hashedURI = hash.digest('hex');
    return path.join(this.cachePath, hashedURI);
  }

  async getETag(schemaUri: string): Promise<string | undefined> {
    await this.init();
    return this.cache[schemaUri]?.eTag;
  }

  async putSchema(schemaUri: string, eTag: string, schemaContent: string): Promise<void> {
    await this.init();
    if (!this.cache[schemaUri]) {
      this.cache[schemaUri] = { eTag, schemaPath: this.getCacheFilePath(schemaUri) };
    } else {
      this.cache[schemaUri].eTag = eTag;
    }
    try {
      const cacheFile = this.cache[schemaUri].schemaPath;
      await fs.writeFile(cacheFile, schemaContent);

      await this.memento.update(CACHE_KEY, this.cache);
    } catch (err) {
      delete this.cache[schemaUri];
      logToExtensionOutputChannel(err);
    }
  }

  async getSchema(schemaUri: string): Promise<string | undefined> {
    await this.init();
    const cacheFile = this.cache[schemaUri]?.schemaPath;
    if (cacheFile && (await fs.pathExists(cacheFile))) {
      return await fs.readFile(cacheFile, { encoding: 'UTF8' });
    }

    return undefined;
  }
}
