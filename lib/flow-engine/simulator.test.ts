import { describe, expect, it, vi } from "vitest";
import type { Trigger } from "./trigger-matcher";
import {
  formatDuration,
  newSimulation,
  simulateInput,
  simulateNoReply,
  type SimulatedPerson,
  type Simulation,
  type SimulationInput,
} from "./simulator";

const node = (id: string, type: string, data: object = {}) => ({ id, type, data, position: { x: 0, y: 0 } });
const action = (id: string, actionType: string, data: object = {}) => node(id, "action", { actionType, ...data });
const say = (id: string, ...lines: string[]) =>
  node(id, "sendMessage", { messages: lines.map((text) => ({ text })) });
const edges = (...specs: string[]) =>
  specs.map((spec, i) => {
    const [from, target] = spec.split(">");
    const [source, sourceHandle] = from.split(".");
    return { id: `e${i}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) };
  });
const trigger = (triggerType: string, data: object = {}) => node("t", "trigger", { triggerType, ...data });
const keyword = trigger("keyword", { keywords: [{ value: "hi", matchType: "contains" }] });
const dm = (text: string): SimulationInput => ({ kind: "message", text });

type Flow = { nodes: unknown; edges: unknown };
const run = (flow: Flow, inputs: SimulationInput[], person: Partial<SimulatedPerson> = {}) =>
  inputs.reduce((sim, input) => simulateInput(flow, sim, input), newSimulation(person));
const texts = (sim: Simulation) => sim.steps.flatMap((s) => (s.kind === "message" ? [s.text] : []));
const problems = (sim: Simulation) => sim.steps.flatMap((s) => (s.kind === "problem" ? [s.text] : []));

describe("triggers", () => {
  it.each<[string, object, SimulationInput, boolean]>([
    ["keyword", { keywords: [{ value: "hi" }] }, dm("hi there"), true],
    ["keyword", { keywords: [{ value: "hi" }] }, dm("this"), false],
    ["keyword", { keywords: [{ value: " " }] }, dm("anything"), false],
    ["keyword", { keywords: [] }, dm("anything"), false],
    ["story_reply", {}, { kind: "story_reply", text: "wow" }, true],
    ["story_reply", {}, dm("wow"), false],
    ["story_mention", {}, { kind: "story_mention" }, true],
    ["ref_link", { ref: "Promo" }, { kind: "ref_link", ref: "promo" }, true],
    ["ref_link", { ref: "promo" }, { kind: "ref_link", ref: "other" }, false],
    ["postback", { payload: "START" }, { kind: "button", payload: "START" }, true],
    ["default", {}, dm("anything"), true],
    ["default", {}, { kind: "story_reply", text: "wow" }, false],
    ["comment_keyword", { keywords: [{ value: "link" }] }, { kind: "comment", text: "link!" }, true],
    ["comment_keyword", { keywords: [{ value: "link" }] }, dm("link"), false],
    ["comment_keyword", { anyComment: true, postIds: ["p1"] }, { kind: "comment", text: "x", postId: "p2" }, false],
  ])("%s %j with %j", (type, data, input, matches) => {
    const flow = { nodes: [trigger(type, data), say("m", "Hello")], edges: edges("t>m") };
    expect(texts(run(flow, [input]))).toEqual(matches ? ["Hello"] : []);
  });

  it("welcome answers only the first message ever", () => {
    const flow = { nodes: [trigger("welcome"), say("m", "Welcome")], edges: edges("t>m") };
    expect(texts(run(flow, [dm("a"), dm("b")]))).toEqual(["Welcome"]);
    expect(texts(run(flow, [dm("a")], { isNew: false }))).toEqual([]);
  });

  it("the default reply respects its cooldown and opt-outs", () => {
    const flow = (cooldownHours?: number) => ({
      nodes: [trigger("default", { cooldownHours }), say("m", "Hello")],
      edges: edges("t>m"),
    });
    expect(texts(run(flow(), [dm("a"), dm("b")]))).toHaveLength(1);
    expect(texts(run(flow(0), [dm("a"), dm("b")]))).toHaveLength(2);
    expect(texts(run(flow(0), [dm("stop"), dm("b")]))).toEqual([]);
  });
});

describe("branches", () => {
  const menu = {
    nodes: [
      keyword,
      node("m", "sendMessage", {
        messages: [{ text: "Pick", quickReplies: [{ id: "a", title: "A" }, { id: "b", title: "B" }] }],
      }),
      say("a", "You picked A"),
      say("other", "Something else"),
    ],
    edges: edges("t>m", "m.opt-a>a"),
  };

  it("waits for a choice and follows only its own branch", () => {
    const waiting = run(menu, [dm("hi")]);
    expect(waiting.status).toBe("waiting");
    expect(texts(waiting)).toEqual(["Pick"]);
    expect(texts(simulateInput(menu, waiting, dm("a")))).toEqual(["Pick", "You picked A"]);
    // B is not connected and there is no plain edge: nothing may be sent.
    expect(texts(simulateInput(menu, waiting, dm("b")))).toEqual(["Pick"]);
    expect(texts(simulateInput(menu, waiting, dm("blah")))).toEqual(["Pick"]);
  });

  it("treats a plain connection as any other reply", () => {
    const flow = { ...menu, edges: edges("t>m", "m.opt-a>a", "m>other") };
    expect(texts(run(flow, [dm("hi"), dm("blah")]))).toEqual(["Pick", "Something else"]);
  });

  it("runs a button's branch even after the flow moved on", () => {
    const first = run(menu, [dm("hi")]);
    const message = first.steps.find((s) => s.kind === "message");
    const payload = message?.kind === "message" ? message.options[0].payload! : "";
    const later = run(menu, [dm("hi"), { kind: "button", payload }, { kind: "button", payload }]);
    expect(texts(later)).toEqual(["Pick", "You picked A", "You picked A"]);
  });

  it("never takes the Yes branch for a No", () => {
    const flow = {
      nodes: [
        keyword,
        node("c", "condition", { conditions: [{ field: "tag", operator: "equals", value: "vip" }] }),
        say("y", "Yes"),
      ],
      edges: edges("t>c", "c.yes>y"),
    };
    expect(texts(run(flow, [dm("hi")]))).toEqual([]);
    expect(texts(run(flow, [dm("hi")], { tags: ["VIP"] }))).toEqual(["Yes"]);
  });
});

describe("questions and waits", () => {
  const ask = (extra: string[] = []) => ({
    nodes: [
      keyword,
      action("q", "askQuestion", {
        question: "Email?",
        answerType: "email",
        saveTo: "Work mail",
        maxRetries: 1,
        timeout: 2,
        timeoutUnit: "hours",
      }),
      say("ok", "Got {{work_mail}}"),
      say("late", "Still there?"),
    ],
    edges: edges("t>q", "q>ok", ...extra),
  });

  it("asks again, then gives up", () => {
    expect(texts(run(ask(), [dm("hi"), dm("no"), dm("me@x.io")]))).toEqual(["Email?", "Email?", "Got me@x.io"]);
    const gaveUp = run(ask(), [dm("hi"), dm("no"), dm("no")]);
    expect(texts(gaveUp)).toEqual(["Email?", "Email?"]);
    expect(gaveUp.status).toBe("idle");
  });

  it("follows No reply when time runs out, and otherwise ends", () => {
    const flow = ask(["q.no_reply>late"]);
    expect(texts(simulateNoReply(flow, run(flow, [dm("hi")])))).toEqual(["Email?", "Still there?"]);
    expect(texts(simulateNoReply(ask(), run(ask(), [dm("hi")])))).toEqual(["Email?"]);
  });

  it("refuses to write after 24 hours of silence", () => {
    const flow = {
      nodes: [keyword, node("d", "delay", { duration: 1, unit: "days" }), say("m", "Hey again")],
      edges: edges("t>d", "d>m"),
    };
    const sim = run(flow, [dm("hi")]);
    expect(texts(sim)).toEqual([]);
    expect(problems(sim)[0]).toContain("24 hours");
    expect(texts(run(flow, [dm("hi")], { platform: "telegram" }))).toEqual(["Hey again"]);
  });

  it("stops an endless loop", () => {
    const flow = { nodes: [keyword, action("a", "addTag", { tagName: "x" })], edges: edges("t>a", "a>a") };
    expect(problems(run(flow, [dm("hi")]))[0]).toContain("loop");
  });
});

describe("comments", () => {
  it("joins texts into the single private reply and blocks a second one", () => {
    const flow = {
      nodes: [
        trigger("comment_keyword", { keywords: [{ value: "link" }], replyText: "Check your DMs" }),
        say("a", "One", "Two"),
        say("b", "Three"),
      ],
      edges: edges("t>a", "a>b"),
    };
    const sim = run(flow, [{ kind: "comment", text: "link" }]);
    expect(texts(sim)).toEqual(["One\n\nTwo", "Check your DMs"]);
    expect(problems(sim)[0]).toContain("one private reply");
  });
});

describe("side effects", () => {
  it("only pretends to call out", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const flow = {
      nodes: [
        keyword,
        action("h", "httpRequest", { method: "GET", url: "https://api.example/x", responseVariable: "stock" }),
        node("ai", "aiResponse", { sendDirectly: false }),
        say("m", "Stock: {{stock}} / {{ai_response}}"),
      ],
      edges: edges("t>h", "h>ai", "ai>m"),
    };
    const sim = run(flow, [dm("hi")]);
    expect(texts(sim)).toEqual(["Stock: [stock] / [The AI writes an answer here]"]);
    expect(sim.steps.filter((s) => s.kind === "event" && s.simulated)).toHaveLength(2);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("stays silent after a handover, and leaves the previous state untouched", () => {
    const flow = { nodes: [keyword, action("h", "humanTakeover")], edges: edges("t>h") };
    const before = newSimulation();
    const sim = simulateInput(flow, before, dm("hi"));
    expect(before.steps).toEqual([]);
    expect(sim.status).toBe("handed_off");
    expect(simulateInput(flow, sim, dm("hi")).steps.at(-1)).toMatchObject({ label: "No automatic reply" });
  });
});

it("formats durations in the largest whole unit", () => {
  expect([1000, 90_000, 3_600_000, 172_800_000].map(formatDuration)).toEqual([
    "1 second",
    "90 seconds",
    "1 hour",
    "2 days",
  ]);
});
