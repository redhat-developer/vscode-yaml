/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as assert from 'assert';
import type { WorkspaceConfiguration } from 'vscode';
import { configureHttpRequestsForUri, DIRECT_PROXY_URL, resolveNoProxy, shouldBypassProxy } from '../src/proxy';

function fakeHttpSettings(values: Record<string, unknown>): WorkspaceConfiguration {
  return {
    get: <T>(key: string, defaultValue?: T): T => (key in values ? (values[key] as T) : (defaultValue as T)),
  } as WorkspaceConfiguration;
}

describe('Proxy settings', () => {
  describe('shouldBypassProxy', () => {
    it('does not bypass when noProxy is empty', () => {
      assert.strictEqual(shouldBypassProxy('https://example.com/schema.json', []), false);
      assert.strictEqual(shouldBypassProxy('https://example.com/schema.json', undefined), false);
    });

    it('matches the domain and its subdomains for a plain entry', () => {
      assert.strictEqual(shouldBypassProxy('https://example.com/schema.json', ['example.com']), true);
      assert.strictEqual(shouldBypassProxy('https://api.example.com/schema.json', ['example.com']), true);
      assert.strictEqual(shouldBypassProxy('https://notexample.com/schema.json', ['example.com']), false);
    });

    it('matches the domain and its subdomains for a leading dot entry', () => {
      assert.strictEqual(shouldBypassProxy('https://example.com/schema.json', ['.example.com']), true);
      assert.strictEqual(shouldBypassProxy('https://api.example.com/schema.json', ['.example.com']), true);
    });

    it('matches subdomains only for a *. entry', () => {
      // Reproduces https://github.com/redhat-developer/vscode-yaml/pull/1134#discussion_r
      assert.strictEqual(shouldBypassProxy('https://squidfunk.github.io/mkdocs-material/schema.json', ['*.github.io']), true);
      assert.strictEqual(shouldBypassProxy('https://github.io/schema.json', ['*.github.io']), false);
    });

    it('matches any host for *', () => {
      assert.strictEqual(shouldBypassProxy('https://example.com/schema.json', ['*']), true);
    });

    it('ignores the port when the entry has no port', () => {
      // Reproduces the localhost schema use case from the PR discussion.
      assert.strictEqual(shouldBypassProxy('http://127.0.0.1:12345/schema.json', ['127.0.0.1']), true);
      assert.strictEqual(shouldBypassProxy('http://localhost:8080/schema.json', ['localhost']), true);
    });

    it('honours the port when the entry has one', () => {
      assert.strictEqual(shouldBypassProxy('http://127.0.0.1:12345/schema.json', ['127.0.0.1:12345']), true);
      assert.strictEqual(shouldBypassProxy('http://127.0.0.1:12346/schema.json', ['127.0.0.1:12345']), false);
      assert.strictEqual(shouldBypassProxy('https://example.com/schema.json', ['example.com:443']), true);
      assert.strictEqual(shouldBypassProxy('http://example.com/schema.json', ['example.com:443']), false);
    });

    it('matches IP addresses exactly', () => {
      assert.strictEqual(shouldBypassProxy('http://127.0.0.1/schema.json', ['127.0.0.1']), true);
      assert.strictEqual(shouldBypassProxy('http://127.0.0.2/schema.json', ['127.0.0.1']), false);
      assert.strictEqual(shouldBypassProxy('http://[::1]:8080/schema.json', ['[::1]']), true);
      assert.strictEqual(shouldBypassProxy('http://[::1]:8080/schema.json', ['[::1]:8080']), true);
      assert.strictEqual(shouldBypassProxy('http://[::2]:8080/schema.json', ['[::1]']), false);
    });

    it('is case-insensitive', () => {
      assert.strictEqual(shouldBypassProxy('https://Example.COM/schema.json', ['EXAMPLE.com']), true);
    });

    it('accepts entries with a scheme', () => {
      assert.strictEqual(shouldBypassProxy('https://example.com/schema.json', ['https://example.com']), true);
    });

    it('ignores a trailing dot in the request host', () => {
      assert.strictEqual(shouldBypassProxy('https://example.com./schema.json', ['example.com']), true);
    });

    it('does not bypass for non-http(s) or malformed URLs', () => {
      assert.strictEqual(shouldBypassProxy('file:///tmp/schema.json', ['*']), false);
      assert.strictEqual(shouldBypassProxy('not a url', ['*']), false);
    });
  });

  describe('configureHttpRequestsForUri', () => {
    function captureConfigureCalls(): {
      calls: Array<[string | undefined, boolean]>;
      configure: (proxyUrl: string | undefined, strictSSL: boolean) => void;
    } {
      const calls: Array<[string | undefined, boolean]> = [];
      return {
        calls,
        configure: (proxyUrl, strictSSL) => calls.push([proxyUrl, strictSSL]),
      };
    }

    it('uses the configured proxy for a host that is not bypassed', () => {
      const { calls, configure } = captureConfigureCalls();
      const settings = fakeHttpSettings({ proxy: 'http://proxy.example.com:8080', noProxy: ['internal.example.com'] });

      configureHttpRequestsForUri('https://example.com/schema.json', settings, configure);

      assert.deepStrictEqual(calls, [['http://proxy.example.com:8080', true]]);
    });

    it('configures a direct connection for a bypassed host', () => {
      const { calls, configure } = captureConfigureCalls();
      const settings = fakeHttpSettings({ proxy: 'http://proxy.example.com:8080', noProxy: ['*.github.io'] });

      configureHttpRequestsForUri('https://squidfunk.github.io/mkdocs-material/schema.json', settings, configure);

      assert.deepStrictEqual(calls, [[DIRECT_PROXY_URL, true]]);
    });

    it('always reconfigures request-light, even without a proxy', () => {
      const { calls, configure } = captureConfigureCalls();
      const settings = fakeHttpSettings({ noProxy: ['*'] });

      configureHttpRequestsForUri('https://example.com/schema.json', settings, configure);

      assert.deepStrictEqual(calls, [[DIRECT_PROXY_URL, true]]);
    });

    it('passes strictSSL through', () => {
      const { calls, configure } = captureConfigureCalls();
      const settings = fakeHttpSettings({ proxy: 'http://proxy.example.com:8080', proxyStrictSSL: false });

      configureHttpRequestsForUri('https://example.com/schema.json', settings, configure);

      assert.deepStrictEqual(calls, [['http://proxy.example.com:8080', false]]);
    });
  });

  describe('resolveNoProxy', () => {
    let originalNoProxy: string | undefined;
    let originalLowerNoProxy: string | undefined;

    beforeEach(() => {
      originalNoProxy = process.env.NO_PROXY;
      originalLowerNoProxy = process.env.no_proxy;
      delete process.env.NO_PROXY;
      delete process.env.no_proxy;
    });

    afterEach(() => {
      if (originalNoProxy === undefined) {
        delete process.env.NO_PROXY;
      } else {
        process.env.NO_PROXY = originalNoProxy;
      }
      if (originalLowerNoProxy === undefined) {
        delete process.env.no_proxy;
      } else {
        process.env.no_proxy = originalLowerNoProxy;
      }
    });

    it('prefers a non-empty setting', () => {
      process.env.NO_PROXY = 'env.example.com';
      assert.deepStrictEqual(resolveNoProxy(['setting.example.com']), ['setting.example.com']);
    });

    it('falls back to the NO_PROXY environment variable', () => {
      process.env.NO_PROXY = 'example.com, localhost:8080';
      assert.deepStrictEqual(resolveNoProxy([]), ['example.com', 'localhost:8080']);
      assert.deepStrictEqual(resolveNoProxy(undefined), ['example.com', 'localhost:8080']);
    });

    it('falls back to the lowercase no_proxy environment variable', () => {
      process.env.no_proxy = 'example.com';
      assert.deepStrictEqual(resolveNoProxy(undefined), ['example.com']);
    });

    it('returns an empty list when nothing is configured', () => {
      assert.deepStrictEqual(resolveNoProxy(undefined), []);
    });
  });
});
