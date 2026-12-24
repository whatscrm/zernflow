/**
 * The CRM connection, with the real sending code, scheduler route and engine.
 * Only the CRM itself, Zernio and the AI model are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { FakeDb, type Row } from "@/test/fake-supabase";

const state = vi.hoisted(() => ({
  db: null as any,
  sent: [] as Array<Record<string, any>>,
}));
vi.mock("@/lib/zernio-client", () => ({
  createZernioClient: () => ({
    messages: {
      sendInboxMessage: async ({ body }: any) => {
        state.sent.push(body);
        return { data: { data: { messageId: `mid-${state.sent.length}` } } };
      },
      getInboxConversationMessages: async () => ({
        data: {
          messages: [
            { id: "1", direction: "incoming", message: "Hi", createdAt: "2026-12-01T10:00:00Z" },
            { id: "2", direction: "outgoing", message: "Hello", createdAt: "2026-12-01T10:01:00Z" },
          ],
        },
      }),
    },
  }),
}));
vi.mock("@/lib/ai", () => ({ summarizeChat: async () => "Wants a demo." }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db.client }));

import { processCrmOutbox, queueLead, resetCrmCoolOff } from "./crm";
import { handleInboundMessage } from "./inbound";
import { sendMessage } from "./outbound";
import { processSequenceSteps } from "./sequence-processor";
import { GET as runScheduler } from "@/app/api/cron/jobs/route";

let db: FakeDb;
let channel: any;
let requests: Array<{ url: string; init: RequestInit; body: Row }>;
let crm: (body: Row) => Response | Promise<Response>;

const answer = (body: Row, status = 200) => Response.json(body, { status });
const down = () => answer({ code: "DOWN" }, 503);
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const outbox = () => db.rows("crm_outbox");
const ofType = (type: string) => requests.filter((r) => r.body.type === type);
const drain = () => processCrmOutbox(db.client, Date.now() + 5000);
const makeDue = () => outbox().forEach((r) => (r.next_attempt_at = ago(1000)));

const lead = () =>
  queueLead(db.client, {
    workspaceId: "ws",
    conversationId: "conv",
    source: { kind: "TEAMMATE", teammateEmail: "t@example.com", flowName: null },
    note: "Asked for prices",
  });
const send = (kind: "reply" | "unprompted") =>
  sendMessage(db.client, { conversationId: "conv", content: { text: "Hey" }, kind });
const dm = (body: string) =>
  handleInboundMessage(db.client, channel, {
    message: { text: body, sender: { id: "igsid-1" } },
    sender: { id: "igsid-1", name: "Ana Silva", username: "ana" },
    lateConversationId: "late-conv",
    preview: body,
  });
const cron = () =>
  runScheduler(
    new NextRequest("http://localhost/api/cron/jobs", {
      headers: { authorization: "Bearer cron" },
    })
  );

beforeEach(() => {
  db = state.db = new FakeDb();
  state.sent.length = 0;
  requests = [];
  resetCrmCoolOff();
  crm = (body) =>
    body.type === "CONTACT_CHECK"
      ? answer({ allowed: true })
      : answer({ leadId: "L1", leadUrl: "https://crm.example.com/leads/L1", created: true });
  vi.stubEnv("CRM_ROUTE_URL", "https://crm.example.com/crm/internal/instagram");
  vi.stubEnv("CRM_ROUTE_KEY", "test-key");
  vi.stubEnv("CRM_WORKSPACE_ID", "ws");
  vi.stubEnv("CRON_SECRET", "cron");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://flow.example.com/");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push({ url, init, body });
    return crm(body);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});

  db.insert("workspaces", {
    id: "ws",
    late_api_key_encrypted: "key",
    automation_enabled: true,
    human_pause_hours: 24,
    global_keywords: [],
  });
  channel = db.insert("channels", {
    id: "ch",
    workspace_id: "ws",
    platform: "instagram",
    late_account_id: "acc",
    username: "ourbrand",
    is_active: true,
  });
  db.insert("contacts", { id: "p", workspace_id: "ws", display_name: "Ana Silva", email: null });
  db.insert("contact_channels", {
    contact_id: "p",
    channel_id: "ch",
    platform_sender_id: "igsid-1",
    platform_username: "ana",
  });
  db.insert("conversations", {
    id: "conv",
    workspace_id: "ws",
    channel_id: "ch",
    contact_id: "p",
    platform: "instagram",
    late_conversation_id: "late-conv",
    status: "open",
    last_inbound_at: ago(HOUR),
    last_message_at: ago(HOUR),
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("switched off", () => {
  it.each(["CRM_ROUTE_URL", "CRM_ROUTE_KEY", "CRM_WORKSPACE_ID"])(
    "asks and sends nothing without %s",
    async (name) => {
      vi.stubEnv(name, "");
      expect((await lead()).queued).toBe(false);
      expect((await send("unprompted")).status).toBe("sent");
      await drain();
      expect(requests).toHaveLength(0);
      expect(outbox()).toHaveLength(0);
    }
  );

  it("leaves other workspaces out, and refuses an address without https", async () => {
    vi.stubEnv("CRM_WORKSPACE_ID", "someone-else");
    expect((await lead()).queued).toBe(false);
    vi.stubEnv("CRM_WORKSPACE_ID", "ws");
    vi.stubEnv("CRM_ROUTE_URL", "http://crm.example.com/");
    expect((await lead()).queued).toBe(false);
    expect(requests).toHaveLength(0);
  });
});

describe("sending a lead", () => {
  it("sends identity, person and summary, links the chat and keeps no copy", async () => {
    await lead();
    const id = outbox()[0].id;
    await drain();
    expect(requests).toHaveLength(1);
    const { init, body } = requests[0];
    expect(init.headers).toMatchObject({ "X-Internal-Auth": "test-key" });
    expect(init.redirect).toBe("manual");
    expect(body).toMatchObject({
      v: 1,
      type: "LEAD_SEND",
      requestId: id,
      identity: {
        platform: "INSTAGRAM",
        accountRef: "acc",
        accountHandle: "ourbrand",
        senderId: "igsid-1",
        handle: "ana",
      },
      person: { name: "Ana Silva" },
      note: "Asked for prices",
      marketingOptOut: false,
      conversation: {
        ref: "conv",
        url: "https://flow.example.com/dashboard/inbox?conversation=conv",
        direction: "INBOUND",
        summary: "Wants a demo.",
      },
    });
    expect(db.rows("crm_links")[0]).toMatchObject({ conversation_id: "conv", lead_id: "L1" });
    expect(outbox()[0]).toMatchObject({ status: "sent", payload: {} });
  });

  it("repeats the very same request until the CRM answers", async () => {
    crm = down;
    await lead();
    await drain();
    expect(outbox()[0]).toMatchObject({ status: "pending", attempts: 1 });
    await drain(); // Not due yet
    expect(requests).toHaveLength(1);
    db.rows("contacts")[0].display_name = "Changed";
    crm = () => answer({ leadId: "L1", leadUrl: null, created: false });
    makeDue();
    await drain();
    expect(requests).toHaveLength(2);
    expect(requests[1].body).toEqual(requests[0].body);
    expect(outbox()[0].status).toBe("sent");
  });

  it("does not queue the same lead twice, and gives up after about three days", async () => {
    crm = down;
    await lead();
    expect((await lead()).queued).toBe(false);
    for (let i = 0; i < 15; i++) {
      makeDue();
      await drain();
    }
    expect(requests).toHaveLength(11);
    expect(outbox()[0]).toMatchObject({ status: "failed", payload: {} });
  });

  it("stops when the person was erased", async () => {
    crm = () => answer({ code: "ERASED", message: "no" }, 422);
    await lead();
    await drain();
    makeDue();
    await drain();
    expect(requests).toHaveLength(1);
    expect(outbox()[0]).toMatchObject({ status: "failed", payload: {} });
    expect(db.rows("crm_links")).toHaveLength(0);
  });

  it.each(["IS_STUDIO", "DO_NOT_CONTACT"])("shows the CRM's message and stops on %s", async (code) => {
    crm = () => answer({ code, message: "Not accepted as a lead" }, 422);
    await lead();
    await drain();
    makeDue();
    await drain();
    expect(requests).toHaveLength(1);
    expect(outbox()[0]).toMatchObject({ status: "failed", last_error: "Not accepted as a lead" });
    expect(db.rows("crm_links")).toHaveLength(0);
  });

  it("sends contacts of other platforms nowhere", async () => {
    db.rows("conversations")[0].platform = "facebook";
    expect((await lead()).queued).toBe(false);
  });

  it("happens in a flow without disturbing the chat, even with the CRM down", async () => {
    crm = down;
    const nodes = [
      { id: "t", type: "trigger", position: { x: 0, y: 0 }, data: { triggerType: "keyword" } },
      { id: "c", type: "action", position: { x: 0, y: 0 }, data: { actionType: "sendToCrm", note: "Said {{message}}" } },
      { id: "m", type: "sendMessage", position: { x: 0, y: 0 }, data: { messages: [{ text: "Thanks" }] } },
    ];
    const edges = [
      { id: "1", source: "t", target: "c" },
      { id: "2", source: "c", target: "m" },
    ];
    db.insert("flows", { id: "f", name: "Leads", workspace_id: "ws", status: "published", version: 1, nodes, edges });
    db.insert("flow_versions", { flow_id: "f", version: 1, nodes, edges });
    db.insert("triggers", {
      flow_id: "f",
      channel_id: null,
      type: "keyword",
      config: { keywords: [{ value: "demo", matchType: "contains" }] },
      is_active: true,
      priority: 0,
    });
    await dm("demo please");
    expect(state.sent.map((m) => m.message)).toEqual(["Thanks"]);
    expect(outbox()[0].payload).toMatchObject({
      source: { kind: "FLOW", flowName: "Leads" },
      note: "Said demo please",
    });
  });
});

describe("asking before automatic messages", () => {
  it("sends what the CRM allows and blocks what it does not", async () => {
    expect((await send("unprompted")).status).toBe("sent");
    crm = () => answer({ allowed: false, reason: "DO_NOT_CONTACT" });
    expect(await send("unprompted")).toMatchObject({ status: "refused", reason: "crm_blocked" });
    expect(state.sent).toHaveLength(1);
  });

  it("holds automatic messages without a clear answer, but still answers people", async () => {
    crm = () => answer({ something: "else" });
    expect(await send("unprompted")).toMatchObject({ reason: "crm_unavailable" });
    crm = down;
    expect(await send("unprompted")).toMatchObject({ reason: "crm_unavailable" });
    const asked = requests.length;
    expect((await send("reply")).status).toBe("sent");
    expect(requests).toHaveLength(asked);
  });

  it("does not wait for a dead CRM again and again", async () => {
    crm = () => Promise.reject(new Error("offline"));
    for (let i = 0; i < 5; i++) await send("unprompted");
    expect(requests).toHaveLength(1);
  });

  it("keeps a sequence step for later", async () => {
    db.insert("sequences", {
      id: "s",
      workspace_id: "ws",
      status: "active",
      steps: [{ type: "message", content: "Day 1" }],
    });
    db.insert("sequence_enrollments", {
      sequence_id: "s",
      contact_id: "p",
      channel_id: "ch",
      next_step_at: ago(1000),
    });
    crm = down;
    await processSequenceSteps(db.client);
    const enrollment = db.rows("sequence_enrollments")[0];
    expect(enrollment).toMatchObject({ status: "active", current_step_index: 0, claimed_at: null });
    expect(Date.parse(enrollment.next_step_at)).toBeGreaterThan(Date.now());

    crm = () => answer({ allowed: true });
    resetCrmCoolOff();
    enrollment.next_step_at = ago(1000);
    await processSequenceSteps(db.client);
    expect(state.sent.map((m) => m.message)).toEqual(["Day 1"]);
    expect(enrollment.status).toBe("completed");
  });

  function broadcast() {
    db.insert("broadcasts", { id: "b", workspace_id: "ws", status: "sending", message_content: { text: "Sale" } });
    db.insert("broadcast_recipients", { id: "r", broadcast_id: "b", contact_id: "p", channel_id: "ch", status: "pending" });
    db.insert("scheduled_jobs", {
      type: "send_broadcast",
      payload: { broadcastId: "b", recipientId: "r" },
      run_at: ago(1000),
    });
  }

  it("holds a broadcast without losing it or using up tries", async () => {
    broadcast();
    crm = down;
    const job = db.rows("scheduled_jobs")[0];
    for (let i = 0; i < 5; i++) {
      job.run_at = ago(1000);
      await cron();
    }
    expect(job).toMatchObject({ status: "pending", attempts: 0 });
    expect(db.rows("broadcast_recipients")[0].status).toBe("pending");
    expect(state.sent).toHaveLength(0);

    crm = () => answer({ allowed: true });
    resetCrmCoolOff();
    job.run_at = ago(1000);
    await cron();
    await cron();
    expect(state.sent.map((m) => m.message)).toEqual(["Sale"]);
    expect(db.rows("broadcast_recipients")[0].status).toBe("sent");
  });

  it("drops a held broadcast once the 24-hour window has closed", async () => {
    broadcast();
    crm = down;
    db.rows("conversations")[0].last_inbound_at = ago(25 * HOUR);
    await cron();
    expect(db.rows("broadcast_recipients")[0].status).toBe("failed");
    expect(state.sent).toHaveLength(0);
  });

  it("holds a delayed flow step where it is", async () => {
    const nodes = [
      { id: "d", type: "delay", position: { x: 0, y: 0 }, data: { duration: 1, unit: "hours" } },
      { id: "m", type: "sendMessage", position: { x: 0, y: 0 }, data: { messages: [{ text: "Still there?" }] } },
    ];
    const edges = [{ id: "1", source: "d", target: "m" }];
    db.insert("flows", { id: "f", workspace_id: "ws", status: "published", version: 1, nodes, edges });
    db.insert("flow_versions", { flow_id: "f", version: 1, nodes, edges });
    const session = db.insert("flow_sessions", {
      flow_id: "f",
      contact_id: "p",
      channel_id: "ch",
      conversation_id: "conv",
      current_node_id: "d",
    });
    const job = db.insert("scheduled_jobs", {
      type: "resume_flow",
      run_at: ago(1000),
      payload: {
        sessionId: session.id,
        flowId: "f",
        channelId: "ch",
        contactId: "p",
        conversationId: "conv",
        workspaceId: "ws",
        nodeId: "d",
      },
    });
    crm = down;
    await cron();
    expect(session).toMatchObject({ status: "active", current_node_id: "d" });
    expect(job).toMatchObject({ status: "pending", attempts: 0 });
    crm = () => answer({ allowed: true });
    resetCrmCoolOff();
    job.run_at = ago(1000);
    await cron();
    expect(state.sent.map((m) => m.message)).toEqual(["Still there?"]);
  });
});

describe("STOP and summaries", () => {
  const link = (values: Row = {}) =>
    db.insert("crm_links", { conversation_id: "conv", workspace_id: "ws", lead_id: "L1", ...values });

  it("applies STOP at once and reports it for linked people only", async () => {
    await dm("STOP");
    expect(db.rows("contacts")[0].is_subscribed).toBe(false);
    expect(outbox()).toHaveLength(0);

    link();
    crm = down;
    await dm("START");
    await dm("STOP");
    expect(db.rows("contacts")[0].is_subscribed).toBe(false);
    crm = () => answer({});
    await drain();
    expect(ofType("MARKETING_PREFERENCE").map((r) => r.body.optedOut)).toEqual([false, true]);
  });

  it("reports a STOP written while the lead was still on its way", async () => {
    crm = down;
    await lead();
    await drain();
    await dm("STOP");
    crm = () => answer({ leadId: "L1", leadUrl: null, created: true });
    makeDue();
    await drain();
    expect(ofType("MARKETING_PREFERENCE").map((r) => r.body.optedOut)).toEqual([true]);
  });

  it("sends one summary once a linked chat went quiet", async () => {
    link({ summarized_at: ago(48 * HOUR) });
    await drain();
    expect(requests).toHaveLength(0); // Still busy: the last message is an hour old
    db.rows("conversations")[0].last_message_at = ago(7 * HOUR);
    crm = () => answer({});
    await drain();
    await drain();
    expect(ofType("CONVERSATION_SUMMARY")).toHaveLength(1);
  });

  it("does not repeat a summary the CRM refused", async () => {
    link({ summarized_at: ago(48 * HOUR) });
    db.rows("conversations")[0].last_message_at = ago(7 * HOUR);
    crm = () => answer({ code: "BAD", message: "no" }, 400);
    await drain();
    await drain();
    expect(requests).toHaveLength(1);
  });
});
