import { describe, expect, it } from "vitest";
import { FLOW_TEMPLATES } from "./flow-templates";
import { findNextEdge, listOptions, normalizeNodes, validateFlow } from "./flow-engine/graph";
import {
  newSimulation,
  simulateInput,
  simulateNoReply,
  type SimulatedPerson,
  type Simulation,
  type SimulationInput,
} from "./flow-engine/simulator";
import type { MessageItem } from "./flow-engine/types";

const template = (id: string) => FLOW_TEMPLATES.find((t) => t.id === id)!;
const dm = (text: string): SimulationInput => ({ kind: "message", text });
const sent = (sim: Simulation) => sim.steps.flatMap((s) => (s.kind === "message" ? [s] : []));
const texts = (sim: Simulation) => sent(sim).map((m) => m.text);

function play(id: string, inputs: SimulationInput[], person: Partial<SimulatedPerson> = {}) {
  const sim = inputs.reduce((s, i) => simulateInput(template(id), s, i), newSimulation(person));
  expect(sim.steps.filter((s) => s.kind === "problem")).toEqual([]);
  return sim;
}

describe("every template", () => {
  it.each(FLOW_TEMPLATES)("$name only needs its example text replaced", ({ nodes, edges }) => {
    const problems = validateFlow(nodes, edges).map((p) => p.message);
    expect(problems.filter((m) => !m.startsWith("Replace the example text"))).toEqual([]);
  });

  it.each(FLOW_TEMPLATES)("$name is fully wired", ({ nodes, edges }) => {
    const ids = nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const edge of edges) {
      expect(ids).toContain(edge.source);
      expect(ids).toContain(edge.target);
    }
    for (const node of normalizeNodes(nodes)) {
      if (node.type !== "trigger") expect(edges.some((e) => e.target === node.id)).toBe(true);
      const options = listOptions((node.data as { messages?: MessageItem[] }).messages);
      const handles = options.filter((o) => !o.isLink).map((o) => o.handle);
      for (const handle of handles) {
        expect(findNextEdge(edges, node.id, [handle])?.sourceHandle).toBe(handle);
      }
      for (const edge of edges.filter((e) => e.source === node.id && e.sourceHandle?.startsWith("opt-"))) {
        expect(handles).toContain(edge.sourceHandle);
      }
    }
  });

  it.each(FLOW_TEMPLATES.filter((t) => t.id !== "out-of-hours"))(
    "$name does not answer a message nobody asked it to",
    (t) => {
      const sim = simulateInput(t, newSimulation(), dm("good morning"));
      expect(sent(sim)).toEqual([]);
    }
  );
});

describe("walking through the templates", () => {
  it("FAQ menu answers, loops back and hands over", () => {
    const sim = play("faq-menu", [dm("help"), dm("Returns"), dm("back to the menu"), dm("talk to a person")]);
    expect(texts(sim)[1]).toContain("return anything");
    expect(sim.status).toBe("handed_off");
  });

  it("comment to link sends one private reply, then the link after a tap", () => {
    const first = play("comment-link", [{ kind: "comment", text: "LINK please" }]);
    expect(sent(first).map((m) => m.via)).toEqual(["private_reply", "public_reply"]);
    const payload = sent(first)[0].options[0].payload!;
    const sim = simulateInput(template("comment-link"), first, { kind: "button", payload });
    expect(sent(sim).at(-1)!.options[0]).toMatchObject({ isLink: true });
    expect(sim.person.tags).toEqual(["comment lead"]);
  });

  it("lead capture checks the email address and notifies the team", () => {
    const sim = play("lead-capture", [
      dm("I'm interested"),
      dm("Sam"),
      dm("not telling"),
      dm("it's Sam@Example.com"),
    ]);
    expect(texts(sim).at(-1)).toBe("Thank you, Sam! We'll be in touch at sam@example.com.");
    expect(sim.person.tags).toEqual(["lead"]);
    expect(sim.steps.at(-1)).toMatchObject({ detail: "New lead: Sam, sam@example.com" });
  });

  it("AI support keeps answering until the person goes quiet", () => {
    const sim = play("ai-support", [dm("question"), dm("and shipping?"), dm("thanks")]);
    expect(sent(sim).filter((m) => m.simulated)).toHaveLength(3);
    const quiet = simulateNoReply(template("ai-support"), sim);
    expect(sent(quiet)).toHaveLength(3);
    expect(quiet.person.tags).toEqual(["helped by AI"]);
  });

  it("AI support hands over what it can't answer", () => {
    const sim = play("ai-support", [dm("question")], { aiHandsOff: true });
    expect(texts(sim)).toEqual(["Good question! I'll ask a colleague, who will answer you here."]);
    expect(sim.status).toBe("handed_off");
  });

  it.each([
    ["1,500 euros", "personal quote", "handed_off"],
    ["200", "Have a look", "idle"],
  ])("quote with a budget of %s", (budget, reply, status) => {
    const sim = play("quote", [dm("how much is it?"), dm("Option B"), dm(budget)]);
    expect(sim.person.tags).toEqual(["wants option B"]);
    expect(texts(sim).at(-1)).toContain(reply);
    expect(sim.status).toBe(status);
  });

  it("story mention says thanks", () => {
    const sim = play("story-mention", [{ kind: "story_mention" }]);
    expect(texts(sim)[0]).toContain("Alex");
  });

  it("out-of-hours only speaks when closed, and only once", () => {
    expect(sent(play("out-of-hours", [dm("hi")]))).toEqual([]);
    const closed = play("out-of-hours", [dm("hi"), dm("anyone?")], { withinBusinessHours: false });
    expect(sent(closed)).toHaveLength(1);
  });
});
