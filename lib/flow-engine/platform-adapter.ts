import type { Platform } from "@/lib/types/database";

interface QuickReply {
  title: string;
  payload: string;
}

interface Button {
  title: string;
  type: "postback" | "url";
  payload?: string;
  url?: string;
}

interface CarouselElement {
  imageUrl?: string;
  title: string;
  subtitle?: string;
  buttons?: Button[];
}

export interface MessageContent {
  text?: string;
  imageUrl?: string;
  quickReplies?: QuickReply[];
  buttons?: Button[];
  carousel?: { elements: CarouselElement[] };
}

export interface AdaptedMessage {
  text: string;
  imageUrl?: string;
  quickReplies?: QuickReply[];
  buttons?: Button[];
  /** Generic template carousel (Facebook/Instagram) */
  template?: {
    type: "generic";
    elements: Array<{
      title: string;
      subtitle?: string;
      imageUrl?: string;
      buttons?: Array<{
        type: "url" | "postback";
        title: string;
        url?: string;
        payload?: string;
      }>;
    }>;
  };
  /** Telegram-native keyboard markup */
  replyMarkup?: {
    type: "inline_keyboard" | "reply_keyboard";
    keyboard: Array<
      Array<{ text: string; callbackData?: string; url?: string }>
    >;
    oneTime?: boolean;
  };
}

/** Meta caps WhatsApp interactive replies at three buttons. */
const WHATSAPP_MAX_REPLY_BUTTONS = 3;

/**
 * Adapts rich message content to work across different platforms.
 * Facebook/Instagram: Full support for quick replies, buttons, carousels.
 * WhatsApp: Reply buttons only, so carousels and link buttons become text.
 * Telegram: Buttons become inline keyboard, carousels become multiple messages.
 * Twitter/X, Bluesky, Reddit: Interactive elements become numbered text options.
 */
export function adaptMessage(
  content: MessageContent,
  platform: Platform
): AdaptedMessage {
  switch (platform) {
    case "facebook":
    case "instagram":
      return adaptForMeta(content);
    case "whatsapp":
      return adaptForWhatsApp(content);
    case "telegram":
      return adaptForTelegram(content);
    case "twitter":
    case "bluesky":
    case "reddit":
    default:
      return adaptForTextOnly(content);
  }
}

/** Limits Meta enforces; anything beyond them makes the whole send fail. */
const META_MAX_BUTTONS = 3;
const META_MAX_QUICK_REPLIES = 13;
const META_MAX_CARDS = 10;
const META_MAX_BUTTON_TITLE = 20;
const META_MAX_CARD_TEXT = 80;

const clip = (text: string, max: number) => Array.from(text).slice(0, max).join("");

function metaButtons(buttons: Button[] | undefined): Button[] {
  return (buttons ?? [])
    .filter((b) => b.title?.trim() && (b.type !== "url" || b.url?.trim()))
    .slice(0, META_MAX_BUTTONS)
    .map((b) => ({
      type: b.type,
      title: clip(b.title.trim(), META_MAX_BUTTON_TITLE),
      ...(b.type === "url" ? { url: b.url!.trim() } : { payload: b.payload || b.title.trim() }),
    }));
}

function adaptForMeta(content: MessageContent): AdaptedMessage {
  const result: AdaptedMessage = {
    text: content.text || "",
    imageUrl: content.imageUrl,
  };

  // Carousel takes priority: send as generic template
  const cards = (content.carousel?.elements ?? []).filter((el) => el.title?.trim());
  if (cards.length) {
    result.template = {
      type: "generic",
      elements: cards.slice(0, META_MAX_CARDS).map((el) => {
        const buttons = metaButtons(el.buttons);
        return {
          title: clip(el.title, META_MAX_CARD_TEXT),
          subtitle: el.subtitle ? clip(el.subtitle, META_MAX_CARD_TEXT) : undefined,
          imageUrl: el.imageUrl || undefined,
          buttons: buttons.length ? buttons : undefined,
        };
      }),
    };
    return result;
  }

  const buttons = metaButtons(content.buttons);
  const quickReplies = (content.quickReplies ?? [])
    .filter((q) => q.title?.trim())
    .map((q) => ({
      title: clip(q.title.trim(), META_MAX_BUTTON_TITLE),
      payload: q.payload || q.title.trim(),
    }));

  // The API takes one or the other. Reply-type buttons can become chips.
  if (buttons.length && quickReplies.length && buttons.every((b) => b.type === "postback")) {
    result.quickReplies = [
      ...buttons.map((b) => ({ title: b.title, payload: b.payload! })),
      ...quickReplies,
    ].slice(0, META_MAX_QUICK_REPLIES);
  } else if (buttons.length) {
    result.buttons = buttons;
  } else if (quickReplies.length) {
    result.quickReplies = quickReplies.slice(0, META_MAX_QUICK_REPLIES);
  }

  return result;
}

/**
 * WhatsApp has no generic template and its interactive replies carry a payload
 * but no URL, so a carousel, a link button, or a fourth option would either be
 * rejected by Meta or arrive with the link stripped. Those degrade to text.
 */
function adaptForWhatsApp(content: MessageContent): AdaptedMessage {
  if (content.carousel?.elements?.length) {
    return adaptCarouselToText(
      content.carousel.elements,
      content.text || "",
      content.imageUrl
    );
  }

  const hasLinkButton = content.buttons?.some((btn) => btn.type === "url");
  const overflows =
    (content.buttons?.length ?? 0) > WHATSAPP_MAX_REPLY_BUTTONS ||
    (content.quickReplies?.length ?? 0) > WHATSAPP_MAX_REPLY_BUTTONS;

  return hasLinkButton || overflows
    ? adaptForTextOnly(content)
    : adaptForMeta(content);
}

function adaptForTelegram(content: MessageContent): AdaptedMessage {
  const text = content.text || "";

  // Carousel: fall back to text with numbered cards
  if (content.carousel?.elements?.length) {
    return adaptCarouselToText(content.carousel.elements, text, content.imageUrl);
  }

  // Convert buttons to inline keyboard format
  if (content.buttons?.length) {
    return {
      text,
      imageUrl: content.imageUrl,
      replyMarkup: {
        type: "inline_keyboard",
        keyboard: content.buttons.map((btn) => [
          {
            text: btn.title,
            ...(btn.type === "url"
              ? { url: btn.url }
              : { callbackData: btn.payload }),
          },
        ]),
      },
    };
  }

  // Convert quick replies to reply keyboard
  if (content.quickReplies?.length) {
    return {
      text,
      imageUrl: content.imageUrl,
      replyMarkup: {
        type: "reply_keyboard",
        keyboard: content.quickReplies.map((qr) => [{ text: qr.title }]),
        oneTime: true,
      },
    };
  }

  return { text, imageUrl: content.imageUrl };
}

function adaptForTextOnly(content: MessageContent): AdaptedMessage {
  let text = content.text || "";

  // Carousel: fall back to text with numbered cards
  if (content.carousel?.elements?.length) {
    return adaptCarouselToText(content.carousel.elements, text, content.imageUrl);
  }

  // Convert buttons/quick replies to numbered text options
  const options: Array<Button | QuickReply> =
    content.buttons || content.quickReplies || [];
  if (options.length) {
    const optionsList = options
      .map((opt, i) => {
        // Without this the link a URL button carries is dropped entirely.
        const link = "url" in opt && opt.url ? `: ${opt.url}` : "";
        return `${i + 1}. ${opt.title}${link}`;
      })
      .join("\n");
    text = text ? `${text}\n\n${optionsList}` : optionsList;
  }

  return { text, imageUrl: content.imageUrl };
}

/**
 * Convert carousel elements to a text-based fallback for platforms
 * that don't support rich carousels.
 */
function adaptCarouselToText(
  elements: CarouselElement[],
  baseText: string,
  imageUrl?: string
): AdaptedMessage {
  const cards = elements.map((el, i) => {
    let card = `${i + 1}. ${el.title}`;
    if (el.subtitle) card += `\n   ${el.subtitle}`;
    if (el.buttons?.length) {
      el.buttons.forEach((btn) => {
        if (btn.type === "url" && btn.url) {
          card += `\n   ${btn.title}: ${btn.url}`;
        } else {
          card += `\n   ${btn.title}`;
        }
      });
    }
    return card;
  });

  const text = baseText
    ? `${baseText}\n\n${cards.join("\n\n")}`
    : cards.join("\n\n");

  return { text, imageUrl };
}
