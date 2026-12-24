/**
 * Links that open a chat with a contact in the Instagram or WhatsApp app, where
 * a person can still write by hand when Meta no longer lets this app send.
 */
export interface DirectChat {
  platform: "instagram" | "whatsapp";
  /** Address of the chat; WhatsApp also takes the message along. */
  url: (text: string) => string;
  /** WhatsApp fills the message in. Instagram has no documented way, so it is copied. */
  prefills: boolean;
  profileUrl: string | null;
}

export interface ContactAddress {
  platform: string;
  username: string | null;
  senderId: string | null;
}

export function directChats(addresses: ContactAddress[]): DirectChat[] {
  const chats = new Map<string, DirectChat>();
  for (const { platform, username, senderId } of addresses) {
    if (platform === "instagram") {
      const handle = username?.trim().replace(/^@/, "") ?? "";
      if (!/^[A-Za-z0-9._]{1,30}$/.test(handle)) continue;
      chats.set(`instagram:${handle.toLowerCase()}`, {
        platform,
        url: () => `https://ig.me/m/${handle}`,
        prefills: false,
        profileUrl: `https://www.instagram.com/${handle}/`,
      });
    } else if (platform === "whatsapp") {
      // WhatsApp's sender id is the phone number in international form.
      const raw = senderId?.trim() ?? "";
      const digits = raw.replace(/[\s()+-]/g, "");
      if (!/^\d{7,15}$/.test(digits)) continue;
      chats.set(`whatsapp:${digits}`, {
        platform,
        url: (text) =>
          `https://wa.me/${digits}${text.trim() ? `?text=${encodeURIComponent(text.trim())}` : ""}`,
        prefills: true,
        profileUrl: null,
      });
    }
  }
  return [...chats.values()];
}
