/**
 * End-to-end tests of what a contact experiences: a DM or comment goes in, and
 * we look at what would be sent. Only Zernio and the AI model are replaced.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb, type Row } from "@/test/fake-supabase";

const zernio = vi.hoisted(() => ({
  sent: [] as Array<Record<string, any>>,
  privateReplies: [] as Array<Record<string, any>>,
  publicReplies: [] as Array<Record<string, any>>,
  history: [] as Array<Record<string, any>>,
  fail: false,
}));
const ai = vi.hoisted(() => ({
  calls: [] as Array<Record<string, any>>,
  reply: { text: "AI answer", handoff: false },
}));

vi.mock("@/lib/zernio-client", () => ({
  createZernioClient: () => ({
    messages: {
      sendInboxMessage: async ({ body }: any) => {
        if (zernio.fail) throw new Error("rejected by Instagram");
        zernio.sent.push(body);
        return { data: { data: { messageId: `mid-${zernio.sent.length}` } } };
      },
      getInboxConversationMessages: async () => ({ data: { messages: zernio.history } }),
    },
    comments: {
      sendPrivateReplyToComment: async ({ path, body }: any) => {
        if (zernio.fail) throw new Error("rejected by Instagram");
        zernio.privateReplies.push({ ...path, ...body });
        return { data: { messageId: "mid-private" } };
      },
      replyToInboxPost: async ({ body }: any) => {
        zernio.publicReplies.push(body);
        return { data: {} };
      },
    },
  }),
}));
vi.mock("@/lib/ai", () => ({
  generateReply: async (request: any) => {
    ai.calls.push(request);
    return ai.reply;
  },
}));

import { handleInboundMessage, handleOutgoingMessage } from "./inbound";
import { processComment } from "./comment-processor";
import { resumeSession } from "./flow-engine/engine";
import { sendMessage } from "./outbound";
import { processSequenceSteps } from "./sequence-processor";

const FLOW = "11111111-2222-3333-4444-555555555555";
const FLOW_B = "99999999-2222-3333-4444-555555555555";

let db: FakeDb;
let channel: any;

const text = (...lines: string[]) => ({ messages: lines.map((t) => ({ text: t })) });
const node = (id: string, type: string, data: Row = {}) => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data,
});
/** How the palette saves an action. */
const action = (id: string, actionType: string, data: Row = {}) =>
  node(id, "action", { actionType, ...data });
/** "a>b" or "a:handle>b" */
const edges = (...specs: string[]) =>
  specs.map((spec, i) => {
    const [from, target] = spec.split(">");
    const at = from.indexOf(":");
    return at === -1
      ? { id: `e${i}`, source: from, target }
      : { id: `e${i}`, source: from.slice(0, at), sourceHandle: from.slice(at + 1), target };
  });

function publish(
  id: string,
  trigger: { type: string; config?: Row } | null,
  nodes: Row[],
  edgeList: Row[]
) {
  db.insert("flows", {
    id,
    workspace_id: "ws",
    status: "published",
    version: 2,
    nodes,
    edges: edgeList,
  });
  db.insert("flow_versions", { flow_id: id, version: 2, nodes, edges: edgeList });
  if (trigger) {
    db.insert("triggers", {
      flow_id: id,
      channel_id: null,
      type: trigger.type,
      config: trigger.config ?? {},
      is_active: true,
      priority: 0,
    });
  }
}

/** A one-message flow. */
const simple = (id: string, type: string, reply: string, config: Row = {}) =>
  publish(
    id,
    { type, config },
    [node("t", "trigger", { triggerType: type }), node("m", "sendMessage", text(reply))],
    edges("t>m")
  );

const dm = (body: string | undefined, message: Row = {}) =>
  handleInboundMessage(db.client, channel, {
    message: { text: body, sender: { id: "igsid-1" }, ...message },
    sender: { id: "igsid-1", name: "Ana Silva", username: "ana" },
    lateConversationId: "late-conv",
    preview: body ?? "",
  });

const replies = () => zernio.sent.map((m) => m.message);
const conversation = () => db.rows("conversations")[0];
const sessions = (status = "active") => db.rows("flow_sessions").filter((s) => s.status === status);

/** Fires the timer of the parked session, as the cron would. */
async function fireTimer() {
  const job = db.rows("scheduled_jobs").at(-1)!;
  const session = db.rows("flow_sessions").find((s) => s.id === job.payload.sessionId)!;
  const { flowId, channelId, contactId, conversationId, workspaceId } = job.payload;
  return resumeSession(db.client, structuredClone(session) as any, {
    triggerId: "",
    flowId,
    channelId,
    contactId,
    conversationId,
    workspaceId,
    incomingMessage: {},
  });
}

beforeEach(() => {
  db = new FakeDb();
  zernio.sent.length = 0;
  zernio.privateReplies.length = 0;
  zernio.publicReplies.length = 0;
  zernio.history = [];
  zernio.fail = false;
  ai.calls.length = 0;
  ai.reply = { text: "AI answer", handoff: false };
  db.insert("workspaces", {
    id: "ws",
    late_api_key_encrypted: "key",
    automation_enabled: true,
    human_pause_hours: 24,
    global_keywords: [],
    ai_knowledge: "Shipping takes 3 days.",
  });
  channel = db.insert("channels", {
    id: "ch",
    workspace_id: "ws",
    platform: "instagram",
    late_account_id: "acc",
    username: "shop",
    is_active: true,
  });
});

describe("no unsolicited replies", () => {
  it("does not match a keyword inside another word", async () => {
    simple(FLOW, "keyword", "Hello!", { keywords: [{ value: "hi" }] });
    await dm("Is this shipping today?");
    expect(replies()).toEqual([]);
    await dm("Hi, are you open?");
    expect(replies()).toEqual(["Hello!"]);
  });

  it("ignores blank keywords instead of matching everything", async () => {
    simple(FLOW, "keyword", "Oops", { keywords: [{ value: "" }, { value: "  " }] });
    expect(await dm("anything")).toBe("no_match");
    expect(replies()).toEqual([]);
  });

  it("sends the default reply once per day, not on every message", async () => {
    simple(FLOW, "default", "We'll get back to you");
    await dm("question one");
    db.rows("flow_sessions").forEach((s) => (s.updated_at = "2020-01-01T00:00:00Z"));
    await dm("question two");
    expect(replies()).toEqual(["We'll get back to you"]);
  });

  it("answers every message only when that was chosen", async () => {
    simple(FLOW, "default", "Reply", { cooldownHours: 0 });
    await dm("one");
    await dm("two");
    expect(replies()).toEqual(["Reply", "Reply"]);
  });

  it.each([
    ["a story mention", undefined, { storyMention: true }],
    ["a story reply", "🔥", { storyReply: true }],
    ["a photo or shared post", undefined, {}],
  ])("does not send default or welcome messages after %s", async (_name, body, extra) => {
    simple(FLOW, "default", "Default");
    simple(FLOW_B, "welcome", "Welcome");
    await dm(body, extra);
    expect(replies()).toEqual([]);
  });

  it("does not welcome someone the business already talked to", async () => {
    simple(FLOW, "welcome", "Welcome!");
    zernio.history = [
      { id: "1", direction: "outgoing", message: "Your order shipped", createdAt: "2026-01-01" },
      { id: "2", direction: "incoming", message: "Thanks", createdAt: "2026-01-02" },
    ];
    await dm("Thanks");
    expect(replies()).toEqual([]);
  });

  it("welcomes a really new contact", async () => {
    simple(FLOW, "welcome", "Welcome {{first_name}}!");
    zernio.history = [{ id: "1", direction: "incoming", message: "Hey", createdAt: "2026-01-02" }];
    await dm("Hey");
    expect(replies()).toEqual(["Welcome Ana!"]);
  });

  it("sends nothing while automation is switched off", async () => {
    simple(FLOW, "keyword", "Hello!", { keywords: ["hi"] });
    db.rows("workspaces")[0].automation_enabled = false;
    expect(await dm("hi")).toBe("automation_off");
    expect(replies()).toEqual([]);
  });

  it("runs what was published, not the draft being edited", async () => {
    simple(FLOW, "keyword", "Published", { keywords: ["hi"] });
    db.rows("flows")[0].nodes[1].data = text("Half-written dra");
    await dm("hi");
    expect(replies()).toEqual(["Published"]);
  });

  it("stops when it seems to be talking to another bot", async () => {
    simple(FLOW, "keyword", "Hello!", { keywords: ["hi"] });
    for (let i = 0; i < 20; i++) await dm("hi");
    expect(zernio.sent).toHaveLength(15);
    expect(conversation()).toMatchObject({ is_automation_paused: true, needs_human: true });
  });
});

describe("people take over from the bot", () => {
  const outgoing = (body: string, id = "native-1") =>
    handleOutgoingMessage(db.client, channel, {
      messageIds: [id],
      text: body,
      lateConversationId: "late-conv",
    });

  beforeEach(() => simple(FLOW, "keyword", "Bot answer", { keywords: ["price"] }));

  it("goes quiet after a reply typed in the Instagram app", async () => {
    await dm("hello");
    expect(await outgoing("Hi Ana, it's Tom")).toBe("human");
    expect(await dm("what's the price?")).toBe("paused");
    expect(replies()).toEqual([]);
  });

  it("does not mistake its own message for a person's", async () => {
    await dm("price");
    expect(await outgoing("Bot answer", "mid-1")).toBe("own");
    // Echo that arrives before the id is known
    db.rows("messages")[0].platform_message_id = null;
    expect(await outgoing("Bot answer", "other-id")).toBe("own");
    expect(conversation().is_automation_paused).toBe(false);
  });

  it("starts answering again when the pause is over", async () => {
    await dm("hello");
    await outgoing("Hi");
    conversation().automation_paused_until = "2020-01-01T00:00:00Z";
    await dm("price");
    expect(replies()).toEqual(["Bot answer"]);
    expect(conversation().is_automation_paused).toBe(false);
  });

  it("cancels a delayed follow-up", async () => {
    publish(
      FLOW_B,
      { type: "keyword", config: { keywords: ["demo"] } },
      [
        node("t", "trigger"),
        node("d", "delay", { duration: 1, unit: "hours" }),
        node("m", "sendMessage", text("Still interested?")),
      ],
      edges("t>d", "d>m")
    );
    await dm("demo");
    expect(sessions()).toHaveLength(1);
    await outgoing("I'll help you personally");
    expect(sessions()).toHaveLength(0);
  });

  it("Human Takeover from the palette pauses the bot and flags the chat", async () => {
    publish(
      FLOW_B,
      { type: "keyword", config: { keywords: ["agent"] } },
      [
        node("t", "trigger"),
        action("h", "humanTakeover", { message: "VIP: {{name}}" }),
        node("m", "sendMessage", text("must not be sent")),
      ],
      edges("t>h", "h>m")
    );
    await dm("agent");
    expect(replies()).toEqual([]);
    expect(conversation()).toMatchObject({
      is_automation_paused: true,
      automation_paused_until: null,
      needs_human: true,
      handoff_note: "VIP: Ana Silva",
    });
    // Once somebody answers, the pause becomes a normal timed one
    await outgoing("Hello, how can I help?");
    expect(conversation().needs_human).toBe(false);
    expect(conversation().automation_paused_until).toEqual(expect.any(String));
  });
});

describe("opting out", () => {
  it("STOP works without setup and ends sequences and flows", async () => {
    simple(FLOW, "default", "Default");
    simple(FLOW_B, "keyword", "Price list", { keywords: ["price"] });
    await dm("hey there");
    const contactId = conversation().contact_id;
    db.insert("sequence_enrollments", { sequence_id: "s", contact_id: contactId });
    zernio.sent.length = 0;

    expect(await dm("Stop")).toBe("keyword");
    expect(db.rows("contacts")[0].is_subscribed).toBe(false);
    expect(db.rows("sequence_enrollments")[0].status).toBe("cancelled");

    db.rows("analytics_events").length = 0; // no cooldown left
    await dm("just chatting");
    expect(replies()).toEqual([]);
    // Something they ask for is still answered
    await dm("price");
    expect(replies()).toEqual(["Price list"]);
  });

  it("survives control words saved as plain strings", async () => {
    db.rows("workspaces")[0].global_keywords = ["help", "menu"];
    simple(FLOW, "keyword", "Hello!", { keywords: ["hi"] });
    await dm("hi");
    expect(replies()).toEqual(["Hello!"]);
  });

  it("refuses unprompted messages to opted-out contacts and outside 24 hours", async () => {
    await dm("hello");
    const request = {
      conversationId: conversation().id,
      content: { text: "Sale!" },
      kind: "unprompted" as const,
    };
    conversation().last_inbound_at = "2020-01-01T00:00:00Z";
    expect(await sendMessage(db.client, request)).toMatchObject({ reason: "outside_window" });
    conversation().last_inbound_at = new Date().toISOString();
    db.rows("contacts")[0].is_subscribed = false;
    expect(await sendMessage(db.client, request)).toMatchObject({ reason: "unsubscribed" });
    expect(zernio.sent).toHaveLength(0);
  });
});

describe("flows built from the palette", () => {
  it("runs tag, field and condition steps", async () => {
    db.insert("tags", { id: "old", workspace_id: "ws", name: "cold" });
    publish(
      FLOW,
      { type: "keyword", config: { keywords: ["buy"] } },
      [
        node("t", "trigger"),
        action("a", "addTag", { tagName: "lead" }),
        action("f", "setCustomField", { fieldSlug: "Last Product", value: "{{message}}" }),
        node("c", "condition", {
          logic: "and",
          conditions: [
            { field: "tag", operator: "equals", value: "lead" },
            { field: "custom_field", key: "last_product", operator: "contains", value: "buy" },
          ],
        }),
        node("yes", "sendMessage", text("Lead: {{last_product}}")),
        node("no", "sendMessage", text("Not a lead")),
      ],
      edges("t>a", "a>f", "f>c", "c:yes>yes", "c:no>no")
    );
    await dm("buy shoes");
    expect(replies()).toEqual(["Lead: buy shoes"]);
    expect(db.rows("contact_tags")).toHaveLength(1);
    expect(sessions("completed")).toHaveLength(1);
  });

  it("follows one of the A/B paths drawn on the canvas", async () => {
    publish(
      FLOW,
      { type: "keyword", config: { keywords: ["go"] } },
      [
        node("t", "trigger"),
        action("s", "abSplit"),
        node("a", "sendMessage", text("A")),
        node("b", "sendMessage", text("B")),
      ],
      edges("t>s", "s:split-0>a", "s:split-1>b")
    );
    await dm("go");
    expect(["A", "B"]).toContain(replies()[0]);
  });

  it("starts at the trigger that matched when a flow has two", async () => {
    publish(
      FLOW,
      { type: "keyword", config: { keywords: ["two"], nodeId: "t2" } },
      [
        node("t1", "trigger"),
        node("t2", "trigger"),
        node("m1", "sendMessage", text("one")),
        node("m2", "sendMessage", text("two")),
      ],
      edges("t1>m1", "t2>m2")
    );
    await dm("two");
    expect(replies()).toEqual(["two"]);
  });

  it("goes to another flow and comes back", async () => {
    simple(FLOW_B, "keyword", "Inner", { keywords: ["zzz"] });
    publish(
      FLOW,
      { type: "keyword", config: { keywords: ["go"] } },
      [
        node("t", "trigger"),
        action("g", "goToFlow", { flowId: FLOW_B, returnAfter: true }),
        node("m", "sendMessage", text("Outer")),
      ],
      edges("t>g", "g>m")
    );
    await dm("go");
    expect(replies()).toEqual(["Inner", "Outer"]);
    expect(sessions()).toHaveLength(0);
  });

  it("survives flows that send each other in circles", async () => {
    const loop = (id: string, other: string, word: string) =>
      publish(
        id,
        { type: "keyword", config: { keywords: [word] } },
        [node("t", "trigger"), action("g", "goToFlow", { flowId: other })],
        edges("t>g")
      );
    loop(FLOW, FLOW_B, "go");
    loop(FLOW_B, FLOW, "back");
    await dm("go");
    expect(sessions()).toHaveLength(0);
  });

  it("fills unknown variables with their fallback, never raw braces", async () => {
    simple(FLOW, "keyword", "Hi {{nickname|friend}}{{missing}}!", { keywords: ["hi"] });
    await dm("hi");
    expect(replies()).toEqual(["Hi friend!"]);
  });
});

describe("waiting for an answer", () => {
  const buttons = () =>
    publish(
      FLOW,
      { type: "keyword", config: { keywords: ["menu"] } },
      [
        node("t", "trigger"),
        node("m", "sendMessage", {
          messages: [
            {
              text: "Pick one",
              quickReplies: [
                { id: "aa", title: "Sizes", payload: "" },
                { id: "bb", title: "Returns", payload: "" },
              ],
            },
          ],
        }),
        node("s", "sendMessage", text("Size guide")),
        node("r", "sendMessage", text("Return policy")),
      ],
      edges("t>m", "m:opt-aa>s", "m:opt-bb>r")
    );

  it("follows the branch of the tapped button", async () => {
    buttons();
    await dm("menu");
    const payload = zernio.sent[0].quickReplies[1].payload;
    expect(await dm("Returns", { quickReplyPayload: payload })).toBe("continued");
    expect(replies()).toEqual(["Pick one", "Return policy"]);
  });

  it("accepts the button's label typed by hand", async () => {
    buttons();
    await dm("menu");
    await dm("sizes");
    expect(replies()).toEqual(["Pick one", "Size guide"]);
  });

  it("still works when an old button is tapped after the flow ended", async () => {
    buttons();
    await dm("menu");
    const payload = zernio.sent[0].quickReplies[0].payload;
    db.rows("flow_sessions").forEach((s) => (s.status = "cancelled"));
    expect(await dm("Sizes", { quickReplyPayload: payload })).toBe("started");
    expect(replies()).toEqual(["Pick one", "Size guide"]);
  });

  it("lets other keywords through while buttons are open", async () => {
    buttons();
    simple(FLOW_B, "keyword", "It costs 10", { keywords: ["price"] });
    await dm("menu");
    await dm("what's the price?");
    expect(replies()).toEqual(["Pick one", "It costs 10"]);
    expect(sessions()).toHaveLength(0);
  });

  const question = () =>
    publish(
      FLOW,
      { type: "keyword", config: { keywords: ["join"] } },
      [
        node("t", "trigger"),
        action("q", "askQuestion", {
          question: "Your email?",
          answerType: "email",
          saveTo: "Lead email",
          retryMessage: "That doesn't look right",
          maxRetries: 1,
          timeout: 2,
          timeoutUnit: "hours",
        }),
        node("ok", "sendMessage", text("Saved {{answer}}")),
        node("late", "sendMessage", text("Still there?")),
      ],
      edges("t>q", "q>ok", "q:no_reply>late")
    );

  it("collects and stores a lead's email, asking again when it is invalid", async () => {
    question();
    await dm("join");
    await dm("not an email");
    await dm("sure, it's Ana@Example.com.");
    expect(replies()).toEqual([
      "Your email?",
      "That doesn't look right",
      "Saved ana@example.com",
    ]);
    expect(db.rows("contacts")[0].email).toBe("ana@example.com");
    expect(db.rows("contact_custom_fields")[0].value).toBe("ana@example.com");
  });

  it("takes the no-reply branch when time runs out", async () => {
    question();
    await dm("join");
    await fireTimer();
    expect(replies()).toEqual(["Your email?", "Still there?"]);
  });

  it("does not continue twice for two quick messages", async () => {
    question();
    await dm("join");
    await Promise.all([dm("a@b.co"), dm("a@b.co")]);
    expect(replies().filter((r) => r.startsWith("Saved"))).toHaveLength(1);
  });

  it("does not ask for anything when the question could not be sent", async () => {
    question();
    zernio.fail = true;
    await dm("join");
    expect(sessions()).toHaveLength(0);
    expect(db.rows("messages")[0].status).toBe("failed");
  });
});

describe("AI replies", () => {
  const aiFlow = (data: Row = {}) =>
    publish(
      FLOW,
      { type: "default", config: { cooldownHours: 0 } },
      [node("t", "trigger"), node("ai", "aiResponse", { systemPrompt: "Be kind", ...data })],
      edges("t>ai")
    );

  it("gives the model the customer's words and the business facts", async () => {
    aiFlow({ knowledge: "Returns within 30 days." });
    zernio.history = [
      { id: "1", direction: "incoming", message: "Hi", createdAt: "2026-01-01" },
      { id: "2", direction: "outgoing", message: "Hello!", createdAt: "2026-01-02" },
    ];
    await dm("How long is shipping?");
    expect(ai.calls[0].history.map((m: any) => [m.direction, m.text])).toEqual([
      ["inbound", "Hi"],
      ["outbound", "Hello!"],
      ["inbound", "How long is shipping?"],
    ]);
    expect(ai.calls[0].knowledge).toEqual(["Shipping takes 3 days.", "Returns within 30 days."]);
    expect(replies()).toEqual(["AI answer"]);
  });

  it("hands over to a person instead of guessing", async () => {
    aiFlow({ handoffMessage: "A colleague will reply soon." });
    ai.reply = { text: "", handoff: true };
    await dm("I want to talk to someone");
    expect(replies()).toEqual(["A colleague will reply soon."]);
    expect(conversation()).toMatchObject({ is_automation_paused: true, needs_human: true });
  });
});

describe("comments", () => {
  const comment = (body: string, extra: Row = {}) =>
    processComment({
      supabase: db.client,
      channel,
      comment: {
        id: "c1",
        postId: "p1",
        text: body,
        author: { id: "igsid-1", username: "ana" },
        ...extra,
      },
    });

  beforeEach(() =>
    publish(
      FLOW,
      { type: "comment_keyword", config: { keywords: ["link"], replyText: "Sent! 📩" } },
      [node("t", "trigger"), node("m", "sendMessage", text("Here you go", "example.com"))],
      edges("t>m")
    )
  );

  it("sends one private reply with the whole text, then the public reply", async () => {
    await comment("LINK please");
    expect(zernio.privateReplies.map((r) => r.message)).toEqual(["Here you go\n\nexample.com"]);
    expect(zernio.publicReplies.map((r) => r.message)).toEqual(["Sent! 📩"]);
    expect(db.rows("comment_logs")[0]).toMatchObject({ dm_sent: true, reply_sent: true });
  });

  it("does not claim a DM was sent when it failed", async () => {
    zernio.fail = true;
    await comment("link");
    expect(zernio.publicReplies).toEqual([]);
    expect(db.rows("comment_logs")[0]).toMatchObject({
      dm_sent: false,
      error: "rejected by Instagram",
    });
  });

  it("answers a comment once, and a person once per post", async () => {
    await comment("link");
    expect(await comment("link")).toMatchObject({ skipped: "already_processed" });
    expect(await comment("link", { id: "c2" })).toMatchObject({ skipped: "repeat_comment" });
    expect(zernio.privateReplies).toHaveLength(1);
  });

  it("does not continue a DM flow with a comment", async () => {
    await dm("hello");
    db.insert("flow_sessions", {
      contact_id: conversation().contact_id,
      channel_id: "ch",
      flow_id: FLOW_B,
      waiting_for_input: true,
      current_node_id: "q",
    });
    await comment("link");
    expect(zernio.privateReplies).toHaveLength(1);
  });
});

describe("sequences", () => {
  const enroll = () => {
    db.insert("sequences", {
      id: "seq",
      workspace_id: "ws",
      status: "active",
      steps: [
        { type: "message", content: "Hi {{first_name}}" },
        { type: "delay", delayMinutes: 60 },
        { type: "message", content: "Second" },
      ],
    });
    db.insert("sequence_enrollments", {
      sequence_id: "seq",
      contact_id: conversation().contact_id,
      channel_id: "ch",
      next_step_at: "2020-01-01T00:00:00Z",
    });
  };

  it("sends a step once and waits for the next", async () => {
    await dm("hello");
    enroll();
    await Promise.all([processSequenceSteps(db.client), processSequenceSteps(db.client)]);
    expect(replies()).toEqual(["Hi Ana"]);
    expect(db.rows("sequence_enrollments")[0]).toMatchObject({ current_step_index: 1 });
  });

  it("waits while a person is talking to the contact", async () => {
    await dm("hello");
    enroll();
    conversation().is_automation_paused = true;
    await processSequenceSteps(db.client);
    expect(replies()).toEqual([]);
    expect(db.rows("sequence_enrollments")[0]).toMatchObject({
      status: "active",
      current_step_index: 0,
    });
  });
});
