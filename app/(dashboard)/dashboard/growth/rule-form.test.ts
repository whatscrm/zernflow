import { describe, expect, it } from "vitest";
import { formProblem, toConfig, toForm } from "./rule-form";

const rule = {
  channel_id: null,
  flow_id: "f1",
  config: {
    keywords: [
      { value: "link", matchType: "exact" as const },
      { value: "info", matchType: "contains" as const },
    ],
    replyText: "One\nTwo",
    postIds: ["p1", "p2"],
    anyComment: true,
  },
};

describe("comment rules", () => {
  it("survives an edit that changes nothing", () => {
    const form = toForm(rule);
    expect(form.channelId).toBe("");
    expect(toConfig(form, rule.config)).toEqual(rule.config);
  });

  it("applies a newly chosen match type to every keyword", () => {
    const form = { ...toForm(rule), matchType: "anywhere" as const };
    expect(toConfig(form, rule.config).keywords).toEqual([
      { value: "link", matchType: "anywhere" },
      { value: "info", matchType: "anywhere" },
    ]);
  });

  it("rejects blank keywords and drops empty entries", () => {
    const form = { ...toForm(rule), keywords: " , ,, " };
    expect(formProblem(form)).toBe("Enter at least one keyword.");
    expect(formProblem(form, { anyComment: true })).toBeNull();
    expect(toConfig({ ...form, keywords: "a,, a ,b" }).keywords?.map((k) => (k as { value: string }).value)).toEqual(["a", "b"]);
  });

  it("clears post scoping and replies when emptied", () => {
    const config = toConfig({ ...toForm(rule), postIds: "", replyText: " \n " }, rule.config);
    expect(config).not.toHaveProperty("postIds");
    expect(config).not.toHaveProperty("replyText");
  });

  it("reads old rules that stored keywords as plain text", () => {
    const form = toForm({ ...rule, config: { keywords: ["a", ""], matchType: "exact" } });
    expect(form).toMatchObject({ keywords: "a", matchType: "exact" });
  });
});
