import type { ProfileSpec } from "../config.js";
import type { SecretStore } from "../secrets.js";
import { minimalEnv } from "../util/env.js";
import { MockTaskRunner, type TaskRunner } from "./runner.js";
import { SdkTaskRunner, type QueryFn } from "./sdk-runner.js";

/** What the app may know about a profile. No credential, no reference to where it is stored. */
export interface PublicProfile {
  id: string;
  label: string;
  provider: ProfileSpec["provider"];
  model?: string;
  projects: string[];
  credentialConfigured: boolean;
  mock: boolean;
}

export class CredentialMissingError extends Error {
  readonly code = "credential_missing";
}

/**
 * Claude profiles = separate Claude accounts / organisations / providers on one agent. Each has its
 * own credential (by reference into the local secret store) and its own project allowlist.
 */
export class ProfileManager {
  private readonly specs = new Map<string, ProfileSpec>();
  private readonly mock = new MockTaskRunner();
  private readonly sdk: SdkTaskRunner;

  constructor(specs: ProfileSpec[], private readonly secrets: SecretStore, sdkQuery?: () => Promise<QueryFn>) {
    for (const s of specs) this.specs.set(s.id, s);
    this.sdk = new SdkTaskRunner(sdkQuery);
  }

  get(id: unknown): ProfileSpec | undefined {
    return typeof id === "string" ? this.specs.get(id) : undefined;
  }

  all(): ProfileSpec[] {
    return [...this.specs.values()];
  }

  async list(): Promise<PublicProfile[]> {
    const out: PublicProfile[] = [];
    for (const p of this.specs.values()) {
      out.push({
        id: p.id, label: p.label, provider: p.provider, projects: [...p.projects],
        credentialConfigured: p.provider === "mock" || p.provider !== "anthropic" || (p.credentialRef ? await this.secrets.has(p.credentialRef) : false),
        mock: p.provider === "mock",
        ...(p.model ? { model: p.model } : {}),
      });
    }
    return out;
  }

  runnerFor(p: ProfileSpec): TaskRunner {
    return p.provider === "mock" ? this.mock : this.sdk;
  }

  /**
   * Environment for the task process. Only the selected profile's credential is included, so tasks of
   * different profiles can never see each other's keys. Bedrock/Vertex use their standard credential
   * chains via the documented Claude Code variables (not tested here — no accounts).
   */
  async envFor(p: ProfileSpec): Promise<Record<string, string>> {
    switch (p.provider) {
      case "mock":
        return minimalEnv();
      case "anthropic": {
        const key = p.credentialRef ? await this.secrets.get(p.credentialRef) : undefined;
        if (!key) throw new CredentialMissingError(`profile ${p.id} has no API key configured on the agent`);
        return minimalEnv({ ANTHROPIC_API_KEY: key });
      }
      case "bedrock":
        return minimalEnv({ CLAUDE_CODE_USE_BEDROCK: "1", ...pick(["AWS_REGION", "AWS_PROFILE", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE"]) });
      case "vertex":
        return minimalEnv({ CLAUDE_CODE_USE_VERTEX: "1", ...pick(["CLOUD_ML_REGION", "ANTHROPIC_VERTEX_PROJECT_ID", "GOOGLE_APPLICATION_CREDENTIALS"]) });
    }
  }
}

function pick(keys: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys) {
    const v = process.env[k];
    if (v) out[k] = v;
  }
  return out;
}
