import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression guard for the owner decision of 2026-12-02: Lumora runs on the Claude subscription only.
 * No source file may bring back a pay-per-use path (an API key, bare mode, a gateway or another provider).
 */
const FORBIDDEN: Array<[RegExp, string]> = [
  [/api\.openai\.com/, "a call to the OpenAI API"],
  [/LUMORA_CONCEPT_ENGINE/, "the paid concept engine switch"],
  [/["'`]--bare["'`]/, "Claude Code bare mode (it has no subscription path)"],
  [/kind === ["'`]apikey["'`]/, "an API-key account"],
  [/env\.ANTHROPIC_API_KEY\s*=/, "setting an Anthropic API key for a run"],
  [/api\.anthropic\.com/, "a direct call to the Anthropic API"],
  [/runWithFallback|agentAccounts|setup-token/, "an account fallback (backup accounts were removed)"],
  [/CLAUDE_CODE_OAUTH_TOKEN\s*=[^=]/, "handing a run another account token"],
  [/readOpenAiKey|keyFiles\(|OPENAI_KEY_FILE/, "reading an API key from a file"],
];

async function sources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await sources(full)));
    else if (/\.(ts|tsx|mjs)$/.test(e.name) && !/\.test\.(ts|tsx|mjs)$/.test(e.name)) out.push(full);
  }
  return out;
}

describe("subscription only (no paid path in the source)", () => {
  it("has no pay-per-use code in server/, src/ or scripts/", async () => {
    const files = (await Promise.all(["server", "src", "scripts"].map((d) => sources(path.resolve(d))))).flat();
    expect(files.length).toBeGreaterThan(30);
    const found: string[] = [];
    for (const file of files) {
      const text = await fs.readFile(file, "utf8");
      for (const [re, what] of FORBIDDEN) if (re.test(text)) found.push(`${path.relative(process.cwd(), file)}: ${what}`);
    }
    expect(found).toEqual([]);
  });

  it("the OpenAI engine file is gone", async () => {
    await expect(fs.stat(path.resolve("server/openai.ts"))).rejects.toThrow();
  });
});

describe("no code path can pass a key or token to the agent", () => {
  it("every launch of the Claude CLI uses the stripped environment (agentEnv)", async () => {
    const launches: string[] = [];
    for (const file of ["server/agents.ts", "server/plugin.ts"]) {
      const lines = (await fs.readFile(path.resolve(file), "utf8")).split("\n");
      lines.forEach((line, n) => { if (line.includes("runProcess(claudeBin")) launches.push(`${file}:${n + 1} ${/(agentEnv|runEnv)\(/.test(line) ? "ok" : "NO agentEnv"}`); });
    }
    expect(launches.length).toBeGreaterThanOrEqual(6);
    expect(launches.filter((l) => l.endsWith("NO agentEnv"))).toEqual([]);
  });

  it("runEnv (the run environment) is agentEnv plus only the switch that keeps CLAUDE.md out: no key or token survives", async () => {
    const { runEnv } = await import("./agents");
    expect(runEnv({ PATH: "p", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_OAUTH_TOKEN: "o", MY_SECRET: "s" })).toEqual({ PATH: "p", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" });
  });

  it("agentEnv takes only the server environment: there is no parameter a secret could come in through", async () => {
    const { agentEnv } = await import("./accounts");
    expect(agentEnv.length).toBe(1);
    const out = agentEnv({ PATH: "p", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_OAUTH_TOKEN: "o", OPENAI_API_KEY: "x" });
    expect(out).toEqual({ PATH: "p" });
  });

  it("the agent command lines carry no key, token or secret", async () => {
    const { productionArgs } = await import("./gate");
    const { LOGIN } = await import("./accounts");
    const args = productionArgs(LOGIN, { mcp: "m.json", settings: "s.json" });
    expect(args.join(" ")).not.toMatch(/sk-|api[-_]?key|oauth|--bare/i);
  });
});
