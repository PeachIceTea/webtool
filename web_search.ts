/**
 * Web Search Extension
 *
 * Replicates Unsloth's web_search tool: DuckDuckGo search + URL fetch.
 * Uses a bundled Python venv with the `ddgs` package for searching,
 * `requests` for URL fetching, and `html2text` for readable text extraction.
 *
 * Usage:
 *   pi -e ./web-search.ts
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── venv management ──────────────────────────────────────────

const VENV_DIR = join(__dirname, ".web-search-venv");
const DDGS_VERSION = "9.14.4";

function getPythonPath(): string {
  if (process.platform === "win32") {
    return join(VENV_DIR, "Scripts", "python.exe");
  }
  return join(VENV_DIR, "bin", "python");
}

let venvPromise: Promise<void> | undefined;

async function ensureVenv(): Promise<void> {
  if (!venvPromise) {
    venvPromise = createVenvIfNeeded().catch((error) => {
      venvPromise = undefined;
      throw error;
    });
  }
  return venvPromise;
}

async function createVenvIfNeeded(): Promise<void> {
  const pythonPath = getPythonPath();
  if (await import("node:fs").then((fs) => fs.existsSync(pythonPath))) return; // venv already exists

  // Create venv
  await execFileAsync("python3", ["-m", "venv", VENV_DIR], {
    stdio: "pipe",
    maxBuffer: 10 * 1024 * 1024,
  });

  // Install ddgs + deps for URL fetching
  const pip =
    process.platform === "win32"
      ? join(VENV_DIR, "Scripts", "pip.exe")
      : join(VENV_DIR, "bin", "pip");
  await execFileAsync(
    pip,
    ["install", `ddgs==${DDGS_VERSION}`, "requests", "html2text"],
    { stdio: "pipe", timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
  );
}

// ── Python script paths ─────────────────────────────────────

const SEARCH_SCRIPT_PATH = join(__dirname, "search.py");
const FETCH_SCRIPT_PATH = join(__dirname, "fetch.py");

async function runPythonScript(
  scriptPath: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
  await ensureVenv();
  const python = getPythonPath();
  const { stdout, stderr } = await execFileAsync(
    python,
    [scriptPath, ...args],
    {
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 300_000,
      signal,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  if (stderr) {
    // stderr is non-fatal; ddgs sometimes writes warnings there
  }
  return stdout.trim();
}

async function webSearch(
  query: string,
  maxResults: number,
  timeout: number,
  signal?: AbortSignal,
): Promise<string> {
  let raw: string;
  try {
    raw = await runPythonScript(
      SEARCH_SCRIPT_PATH,
      [query, String(maxResults), String(timeout)],
      signal,
    );
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return "Search cancelled.";
    }
    return `Search failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return `Search failed (bad output): ${raw.slice(0, 500)}`;
  }
  if (parsed.error) {
    return `Search failed: ${parsed.error}`;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return "No results found.";
  }
  const parts = parsed.map(
    (r: { title: string; url: string; snippet: string }) =>
      `Title: ${r.title}\nURL: ${r.url}\nSnippet: ${r.snippet}`,
  );
  const text = parts.join("\n\n---\n\n");
  return (
    text +
    "\n\n---\n\n" +
    "IMPORTANT: These are only short snippets. " +
    "To get the full page content, call web_search with " +
    'the url parameter (e.g. {"url": "<URL>"}).'
  );
}

async function fetchUrl(
  url: string,
  maxChars: number,
  signal?: AbortSignal,
): Promise<string> {
  const validationError = await validateFetchUrl(url);
  if (validationError) return `Failed to fetch URL: ${validationError}`;

  let raw: string;
  try {
    raw = await runPythonScript(
      FETCH_SCRIPT_PATH,
      [url, String(maxChars)],
      signal,
    );
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return "Failed to fetch URL: cancelled";
    }
    return `Failed to fetch URL: ${error instanceof Error ? error.message : String(error)}`;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return `Failed to fetch URL (bad output): ${raw.slice(0, 500)}`;
  }
  if (parsed.error) {
    return `Failed to fetch URL: ${parsed.error}`;
  }
  return parsed.content ?? "(page returned no readable text)";
}

function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 6) {
    const normalized = address.toLowerCase();
    return (
      normalized === "::1" ||
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("fe80:")
    );
  }

  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return true;
  const [a, b] = octets;
  return (
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 0
  );
}

async function validateFetchUrl(url: string): Promise<string | undefined> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "invalid URL";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "only http and https URLs are supported";
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookup(parsed.hostname, { all: true, verbatim: true });
  } catch (error) {
    return `failed to resolve hostname: ${error instanceof Error ? error.message : String(error)}`;
  }

  if (addresses.some(({ address }) => isPrivateAddress(address))) {
    return "refusing to fetch loopback, private, or link-local addresses";
  }
}

// ── Extension ────────────────────────────────────────────────

const WebSearchParams = Type.Object({
  query: Type.Optional(Type.String({ description: "The search query" })),
  url: Type.Optional(
    Type.String({
      description:
        "A URL to fetch full page content from (instead of searching). Use this to read a page found in search results.",
    }),
  ),
});

export default function webSearchExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description:
      "Search the web and fetch page content. Returns snippets for all results. Use the url parameter to fetch full page text from a specific URL.",
    parameters: WebSearchParams,

    async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
      if (params.url && params.url.trim()) {
        const content = await fetchUrl(params.url.trim(), 16000, signal);
        const domain = (() => {
          try {
            return new URL(params.url).hostname.replace(/^www\./, "");
          } catch {
            return "";
          }
        })();
        return {
          content: [{ type: "text", text: content }],
          details: {
            mode: "url_fetch",
            url: params.url.trim(),
            domain,
          },
        };
      }

      const query = params.query?.trim();
      if (!query) {
        return {
          content: [{ type: "text", text: "No query provided." }],
          details: { mode: "search", query: "" },
        };
      }

      const result = await webSearch(query, 5, 300, signal);
      return {
        content: [{ type: "text", text: result }],
        details: { mode: "search", query },
      };
    },

    renderCall(args, theme, _context) {
      if (args.url) {
        let domain = "";
        try {
          domain = new URL(args.url).hostname.replace(/^www\./, "");
        } catch {}
        const text =
          theme.fg("toolTitle", theme.bold("web_search ")) +
          theme.fg("muted", `(reading ${domain || "page"})`) +
          theme.fg("dim", ` ${args.url}`);
        return new Text(text, 0, 0);
      }
      const query = args.query || "";
      const text =
        theme.fg("toolTitle", theme.bold("web_search ")) +
        theme.fg(
          "accent",
          query.length > 80 ? query.slice(0, 80) + "..." : query,
        );
      return new Text(text, 0, 0);
    },

    renderResult(result, _options, theme, _context) {
      const details =
        (result.details as {
          mode?: string;
          query?: string;
          domain?: string;
        }) ?? {};
      const content = result.content[0];

      if (content?.type === "text") {
        const text = content.text;
        if (
          !text ||
          text === "No query provided." ||
          text === "No results found."
        ) {
          return new Text(theme.fg("warning", text), 0, 0);
        }
        if (details.mode === "url_fetch") {
          // Check for truncation
          const truncated =
            text.includes("... (truncated") ||
            text.includes("... (download truncated");
          const summary = text.length > 200 ? `${text.slice(0, 200)}...` : text;
          const lines = summary.split("\n").slice(0, 3);
          let out = theme.fg("success", `✓ ${details.domain || "page"}: `);
          out += theme.fg("muted", lines.join("\n"));
          if (truncated) out += `\n${theme.fg("dim", "(truncated)")}`;
          return new Text(out, 0, 0);
        }
        // Search results — show snippet count
        const sources = text.split("\n---\n").filter((b: string) => b.trim());
        const parsed = sources
          .map((b: string) => {
            const title = b.match(/Title:\s*(.+)/)?.[1]?.trim();
            const url = b.match(/URL:\s*(.+)/)?.[1]?.trim();
            return { title, url };
          })
          .filter((s: { title?: string; url?: string }) => s.title && s.url);

        if (parsed.length > 0) {
          const summary = parsed
            .slice(0, 3)
            .map((s: { title?: string; url?: string }) => s.title);
          let out = theme.fg(
            "success",
            `✓ ${parsed.length} result${parsed.length > 1 ? "s" : ""}: `,
          );
          out += theme.fg("muted", summary.join(", "));
          if (parsed.length > 3)
            out += theme.fg("dim", ` (+${parsed.length - 3} more)`);
          return new Text(out, 0, 0);
        }
        return new Text(theme.fg("muted", text.slice(0, 200)), 0, 0);
      }
      return new Text(theme.fg("muted", "No content"), 0, 0);
    },
  });
}
