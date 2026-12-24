/**
 * In-memory stand-in for the Supabase client: just the query features the
 * automation code uses, with real filtering, so tests run the real engine.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";

export type Row = Record<string, any>;
type Test = (row: Row) => boolean;

const DEFAULTS: Record<string, () => Row> = {
  flow_sessions: () => ({
    status: "active",
    waiting_for_input: false,
    waiting_until: null,
    flow_stack: [],
    variables: {},
    current_node_id: null,
  }),
  conversations: () => ({
    is_automation_paused: false,
    automation_paused_until: null,
    needs_human: false,
    unread_count: 0,
  }),
  contacts: () => ({ is_subscribed: true }),
  messages: () => ({ platform_message_id: null, attachments: null }),
  scheduled_jobs: () => ({ status: "pending", attempts: 0 }),
  crm_outbox: () => ({
    status: "pending",
    attempts: 0,
    next_attempt_at: new Date().toISOString(),
    last_error: null,
  }),
  crm_links: () => ({ summarized_at: new Date().toISOString() }),
  sequence_enrollments: () => ({ status: "active", current_step_index: 0, claimed_at: null }),
};

const UNIQUE: Record<string, string[]> = {
  webhook_events: ["event_id"],
  conversations: ["channel_id", "contact_id"],
  contact_channels: ["channel_id", "platform_sender_id"],
  comment_logs: ["channel_id", "platform_comment_id"],
  tags: ["workspace_id", "name"],
  contact_tags: ["contact_id", "tag_id"],
  custom_field_definitions: ["workspace_id", "slug"],
  contact_custom_fields: ["contact_id", "field_id"],
  sequence_enrollments: ["sequence_id", "contact_id"],
};

/** Foreign keys used by embedded selects: child table -> { embed name: [column, table] } */
const PARENTS: Record<string, Record<string, [string, string]>> = {
  triggers: { flows: ["flow_id", "flows"] },
  contact_tags: { tags: ["tag_id", "tags"] },
  contact_custom_fields: { custom_field_definitions: ["field_id", "custom_field_definitions"] },
  conversations: {
    contacts: ["contact_id", "contacts"],
    channels: ["channel_id", "channels"],
    workspaces: ["workspace_id", "workspaces"],
  },
  sequence_enrollments: { sequences: ["sequence_id", "sequences"] },
  crm_links: { conversations: ["conversation_id", "conversations"] },
  broadcast_recipients: {
    contacts: ["contact_id", "contacts"],
    channels: ["channel_id", "channels"],
    broadcasts: ["broadcast_id", "broadcasts"],
  },
};
const CHILDREN: Record<string, string[]> = { contacts: ["contact_tags", "contact_custom_fields"] };

const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));
const cmp = (a: any, b: any) => {
  const isDate = (v: any) => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v);
  return isDate(a) && isDate(b) ? Date.parse(a) - Date.parse(b) : a < b ? -1 : a > b ? 1 : 0;
};
const contains = (a: any, b: any): boolean =>
  b && typeof b === "object"
    ? !!a && Object.entries(b).every(([k, v]) => contains(a[k], v))
    : a === b;

/** Splits at commas that are not inside brackets. */
const splitTopLevel = (expression: string): string[] => {
  const parts = [""];
  let depth = 0;
  for (const char of expression) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
};

export class FakeDb {
  tables: Record<string, Row[]> = {};
  private seq = 0;

  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }

  insert(table: string, values: Row): Row {
    const now = new Date().toISOString();
    const row = {
      id: `${table}-${++this.seq}`,
      created_at: now,
      updated_at: now,
      ...DEFAULTS[table]?.(),
      ...clone(values),
    };
    this.rows(table).push(row);
    return row;
  }

  embed(table: string, row: Row): Row {
    const out = clone(row);
    for (const [name, [column, parent]] of Object.entries(PARENTS[table] ?? {})) {
      out[name] = clone(this.rows(parent).find((p) => p.id === row[column]) ?? null);
    }
    for (const child of CHILDREN[table] ?? []) {
      out[child] = this.rows(child)
        .filter((c) => c[`${table.slice(0, -1)}_id`] === row.id)
        .map((c) => this.embed(child, c));
    }
    return out;
  }

  get client(): SupabaseClient<Database> {
    return {
      from: (table: string) => new Query(this, table),
      rpc: async (name: string, args: Row) => {
        if (name === "increment_unread") {
          const row = this.rows("conversations").find((c) => c.id === args.conv_id);
          if (row) row.unread_count++;
        }
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient<Database>;
  }
}

class Query implements PromiseLike<any> {
  private tests: Test[] = [];
  private action: { kind: string; values?: any; options?: any } = { kind: "select" };
  private sort: Array<[string, boolean]> = [];
  private max = Infinity;
  private one: "single" | "maybe" | null = null;
  private countOnly = false;

  constructor(private db: FakeDb, private table: string) {}

  select(_columns?: string, options?: { head?: boolean }) {
    this.countOnly = !!options?.head;
    return this;
  }
  insert(values: any) {
    this.action = { kind: "insert", values };
    return this;
  }
  update(values: any) {
    this.action = { kind: "update", values };
    return this;
  }
  upsert(values: any, options: any = {}) {
    this.action = { kind: "upsert", values, options };
    return this;
  }
  delete() {
    this.action = { kind: "delete" };
    return this;
  }

  private where(column: string, test: (v: any) => boolean) {
    this.tests.push((row) => test(column.split(".").reduce((v, k) => v?.[k], row as any)));
    return this;
  }
  eq = (c: string, v: any) => this.where(c, (x) => x === v);
  neq = (c: string, v: any) => this.where(c, (x) => x !== v);
  is = (c: string, v: any) => this.where(c, (x) => (x ?? null) === v);
  in = (c: string, v: any[]) => this.where(c, (x) => v.includes(x));
  gte = (c: string, v: any) => this.where(c, (x) => x != null && cmp(x, v) >= 0);
  gt = (c: string, v: any) => this.where(c, (x) => x != null && cmp(x, v) > 0);
  lte = (c: string, v: any) => this.where(c, (x) => x != null && cmp(x, v) <= 0);
  lt = (c: string, v: any) => this.where(c, (x) => x != null && cmp(x, v) < 0);
  contains = (c: string, v: any) => this.where(c, (x) => contains(x, v));
  or(expression: string) {
    const parse = (part: string): Test => {
      const group = part.match(/^(and|or)\((.*)\)$/);
      if (group) {
        const inner = splitTopLevel(group[2]).map(parse);
        return (r) => (group[1] === "and" ? inner.every((t) => t(r)) : inner.some((t) => t(r)));
      }
      const [column, op, ...rest] = part.split(".");
      const value = rest.join(".");
      if (op === "is") return (r) => String(r[column] ?? null) === value;
      if (op === "eq") return (r) => String(r[column]) === value;
      if (op === "lt") return (r) => r[column] != null && cmp(r[column], value) < 0;
      throw new Error(`fake supabase: unsupported filter ${part}`);
    };
    const parts = splitTopLevel(expression).map(parse);
    this.tests.push((row) => parts.some((p) => p(row)));
    return this;
  }
  order(column: string, { ascending = true } = {}) {
    this.sort.push([column, ascending]);
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  single() {
    this.one = "single";
    return this;
  }
  maybeSingle() {
    this.one = "maybe";
    return this;
  }

  private run(): { data: any; error: any; count?: number } {
    const rows = this.db.rows(this.table);
    const matching = () =>
      rows.filter((r) => {
        const full = this.db.embed(this.table, r);
        return this.tests.every((t) => t(full));
      });
    const { kind, values, options } = this.action;
    const touched: Row[] = [];

    if (kind === "insert" || kind === "upsert") {
      const key =
        kind === "upsert" && options.onConflict
          ? options.onConflict.split(",")
          : (UNIQUE[this.table] ?? ["id"]);
      for (const value of Array.isArray(values) ? values : [values]) {
        // The partial index that keeps one waiting lead or summary per chat
        if (
          this.table === "crm_outbox" &&
          value.type !== "MARKETING_PREFERENCE" &&
          rows.some(
            (r) =>
              r.status === "pending" &&
              r.type === value.type &&
              r.conversation_id === value.conversation_id
          )
        ) {
          return { data: null, error: { code: "23505", message: "dup" } };
        }
        const existing = rows.find((r) =>
          key.every((k: string) => value[k] !== undefined && r[k] === value[k])
        );
        if (!existing) touched.push(this.db.insert(this.table, value));
        else if (kind === "insert") return { data: null, error: { code: "23505", message: "dup" } };
        else if (!options.ignoreDuplicates) touched.push(Object.assign(existing, clone(value)));
      }
    } else if (kind === "update") {
      for (const row of matching()) {
        touched.push(Object.assign(row, { updated_at: new Date().toISOString() }, clone(values)));
      }
    } else if (kind === "delete") {
      const gone = matching();
      this.db.tables[this.table] = rows.filter((r) => !gone.includes(r));
      touched.push(...gone);
    } else {
      touched.push(...matching());
      for (const [column, ascending] of [...this.sort].reverse()) {
        touched.sort((a, b) => cmp(a[column], b[column]) * (ascending ? 1 : -1));
      }
    }

    const data = touched.slice(0, this.max).map((r) => this.db.embed(this.table, r));
    if (this.countOnly) return { data: null, error: null, count: data.length };
    if (!this.one) return { data, error: null, count: data.length };
    if (data.length === 1) return { data: data[0], error: null };
    return data.length === 0 && this.one === "maybe"
      ? { data: null, error: null }
      : { data: null, error: { code: "PGRST116", message: `${data.length} rows` } };
  }

  then<A = any, B = never>(
    ok?: ((v: any) => A | PromiseLike<A>) | null,
    fail?: ((e: any) => B | PromiseLike<B>) | null
  ): Promise<A | B> {
    return new Promise((resolve, reject) => {
      try {
        resolve(this.run());
      } catch (err) {
        reject(err);
      }
    }).then(ok, fail);
  }
}
