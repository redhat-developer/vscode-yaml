/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { WorkspaceConfiguration } from 'vscode';
import { configure as configureHttpRequests } from 'request-light';

/**
 * A proxy URL that request-light cannot handle. `request-light` only creates a
 * proxy agent for `http:` and `https:` URLs and returns `null` (a direct
 * connection) for everything else. Passing this value therefore disables both
 * the configured proxy and the proxy request-light would otherwise read from
 * the `HTTP_PROXY`/`HTTPS_PROXY` environment variables.
 */
export const DIRECT_PROXY_URL = 'direct:';

interface RequestTarget {
  hostname: string;
  port: string;
}

/**
 * Whether requests to `uri` should bypass the configured proxy according to
 * `http.noProxy`.
 *
 * Supported entry formats (case-insensitive):
 * - `*` matches every host
 * - `example.com` and `.example.com` match the domain and its subdomains
 * - `*.example.com` matches subdomains only
 * - `example.com:8080` matches that domain on that port
 * - IPv4 and IPv6 addresses (optionally with a port) match exactly
 * - an optional scheme, e.g. `https://example.com`
 *
 * Entries without a port match the host on any port.
 */
export function shouldBypassProxy(uri: string, noProxy: readonly string[] | undefined): boolean {
  const target = parseRequestTarget(uri);
  if (!target) {
    return false;
  }

  for (const rawEntry of noProxy ?? []) {
    const entry = normalizeNoProxyEntry(rawEntry);
    if (!entry) {
      continue;
    }

    if (entry === '*') {
      return true;
    }

    const { host, port } = splitHostAndPort(entry);
    if (!host || (port !== undefined && port !== target.port)) {
      continue;
    }

    if (host === '*') {
      return true;
    }

    if (host.startsWith('*.')) {
      const suffix = host.substring(1); // ".example.com"
      if (target.hostname.endsWith(suffix)) {
        return true;
      }
      continue;
    }

    const domain = host.startsWith('.') ? host.substring(1) : host;
    if (isIpAddress(domain)) {
      if (target.hostname === domain) {
        return true;
      }
      continue;
    }

    if (target.hostname === domain || target.hostname.endsWith(`.${domain}`)) {
      return true;
    }
  }

  return false;
}

/**
 * The effective `noProxy` list: the `http.noProxy` setting when it is not
 * empty, otherwise the `NO_PROXY`/`no_proxy` environment variable. This
 * mirrors how VS Code itself chooses proxy bypass rules.
 */
export function resolveNoProxy(setting: readonly string[] | undefined): string[] {
  if (Array.isArray(setting) && setting.length > 0) {
    return [...setting];
  }

  if (typeof process !== 'undefined' && process.env) {
    const envValue = process.env.NO_PROXY || process.env.no_proxy;
    if (envValue) {
      return envValue
        .split(/[\s,]+/)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    }
  }

  return [];
}

/**
 * Configure request-light for a request to `uri`.
 *
 * This is called for every request, including requests that bypass the proxy,
 * because request-light keeps the proxy in module-level state. Skipping the
 * call for a bypassed request would leave the proxy from a previous request in
 * place.
 */
export function configureHttpRequestsForUri(
  uri: string,
  httpSettings: WorkspaceConfiguration,
  configure: (proxyUrl: string | undefined, strictSSL: boolean) => void = configureHttpRequests
): void {
  const proxy = httpSettings.get<string>('proxy') || undefined;
  const strictSSL = httpSettings.get<boolean>('proxyStrictSSL', true);
  const noProxy = resolveNoProxy(httpSettings.get<string[]>('noProxy'));

  configure(shouldBypassProxy(uri, noProxy) ? DIRECT_PROXY_URL : proxy, strictSSL);
}

function parseRequestTarget(uri: string): RequestTarget | undefined {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return undefined;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return undefined;
  }

  return {
    hostname: normalizeHostname(url.hostname),
    port: url.port || (url.protocol === 'https:' ? '443' : '80'),
  };
}

function normalizeHostname(hostname: string): string {
  let normalized = hostname.toLowerCase();
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.substring(1, normalized.length - 1);
  }
  if (normalized.endsWith('.')) {
    normalized = normalized.substring(0, normalized.length - 1);
  }
  return normalized;
}

function normalizeNoProxyEntry(rawEntry: string): string | undefined {
  let entry = rawEntry.trim().toLowerCase();
  if (!entry) {
    return undefined;
  }

  if (entry.includes('://')) {
    try {
      entry = new URL(entry).host;
    } catch {
      return undefined;
    }
  }

  const pathIndex = entry.indexOf('/');
  if (pathIndex !== -1) {
    entry = entry.substring(0, pathIndex);
  }

  return entry || undefined;
}

function splitHostAndPort(entry: string): { host: string; port?: string } {
  if (entry.startsWith('[')) {
    const closingBracket = entry.indexOf(']');
    if (closingBracket === -1) {
      return { host: entry };
    }
    const host = entry.substring(1, closingBracket);
    const remainder = entry.substring(closingBracket + 1);
    return {
      host,
      port: remainder.startsWith(':') ? remainder.substring(1) || undefined : undefined,
    };
  }

  // A single colon separates the host from the port. Multiple colons without
  // brackets are a bare IPv6 address.
  const firstColon = entry.indexOf(':');
  if (firstColon !== -1 && firstColon === entry.lastIndexOf(':')) {
    return {
      host: entry.substring(0, firstColon),
      port: entry.substring(firstColon + 1) || undefined,
    };
  }

  return { host: entry };
}

function isIpAddress(host: string): boolean {
  // IPv4
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return true;
  }
  // IPv6 (brackets already removed by splitHostAndPort/normalizeHostname)
  return host.includes(':');
}
