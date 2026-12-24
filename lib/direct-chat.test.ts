import { describe, expect, it } from "vitest";
import { directChats } from "./direct-chat";

const address = (platform: string, username: string | null, senderId: string | null = null) => ({
  platform,
  username,
  senderId,
});

describe("directChats", () => {
  it("opens the Instagram chat by username", () => {
    const [chat] = directChats([address("instagram", "@ana.silva_1", "1789")]);
    expect(chat.url("Hi")).toBe("https://ig.me/m/ana.silva_1");
    expect(chat.prefills).toBe(false);
  });

  it("takes the message along to WhatsApp", () => {
    const [chat] = directChats([address("whatsapp", null, "+44 7700 900123")]);
    expect(chat.url("Hi & welcome\nAna?")).toBe(
      "https://wa.me/447700900123?text=Hi%20%26%20welcome%0AAna%3F"
    );
    expect(chat.url(" ")).toBe("https://wa.me/447700900123");
  });

  it("offers every app once and skips what it cannot address", () => {
    const chats = directChats([
      address("instagram", "ana"),
      address("instagram", "Ana"),
      address("whatsapp", null, "447700900123"),
      address("instagram", null, "1789"),
      address("instagram", "x/../evil?a=b"),
      address("whatsapp", "ana", "not-a-number"),
      address("facebook", "ana", "123456789"),
    ]);
    expect(chats.map((c) => c.platform)).toEqual(["instagram", "whatsapp"]);
  });
});
