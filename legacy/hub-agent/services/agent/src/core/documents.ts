/** Dashboard and workspace definitions: validated, revisioned, stored by the Core. */
import { validateDocument, type Contracts } from "@nexus/protocol";
import { ConnectorError } from "../connectors/types.js";
import type { CoreStore } from "./store.js";

export type DocumentType = "dashboard" | "workspace";
export type Definition = Record<string, unknown> & { id: string; revision: number };

export class StaleRevision extends Error {
  readonly code = "stale_revision";
  constructor() {
    super("the document changed since it was read");
  }
}

const MAX_DOCUMENTS = 500;

export class Documents {
  constructor(private readonly store: CoreStore, private readonly contracts: Contracts) {}

  private checked(type: DocumentType, definition: unknown): Definition {
    const v = validateDocument(type, JSON.stringify(definition) ?? "", this.contracts);
    if (!v.ok) throw new ConnectorError("invalid", `invalid ${type}: ${v.reason} at ${v.path}`);
    return v.value as Definition;
  }

  get(type: DocumentType, id: string): Definition {
    const d = this.store.get<Definition>(type, id);
    if (!d) throw new ConnectorError("not_found", `unknown ${type}`);
    return d;
  }

  list(type: DocumentType): Definition[] {
    return this.store.list<Definition>(type);
  }

  create(type: DocumentType, definition: unknown): Definition {
    const d = this.checked(type, { ...(definition as object), revision: 1 });
    if (this.store.get(type, d.id)) throw new ConnectorError("invalid", `a ${type} with this id already exists`);
    if (this.store.list(type).length >= MAX_DOCUMENTS) throw new ConnectorError("too_large", `too many ${type}s`);
    this.store.put(type, d.id, d);
    return d;
  }

  /** `baseRevision` must be the stored one: a stale writer is refused, never merged. */
  update(type: DocumentType, definition: unknown, baseRevision: number): Definition {
    const id = (definition as { id?: unknown } | null)?.id;
    const current = this.get(type, typeof id === "string" ? id : "");
    if (current.revision !== baseRevision) throw new StaleRevision();
    const d = this.checked(type, { ...(definition as object), revision: current.revision + 1 });
    this.store.put(type, d.id, d);
    return d;
  }

  /** Callers decide whether deletion needs approval; no remote or MCP surface calls this yet. */
  delete(type: DocumentType, id: string): boolean {
    return this.store.delete(type, id);
  }
}
