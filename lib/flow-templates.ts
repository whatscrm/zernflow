/** Ready-made flows for the template gallery, in exactly the shape the builder saves. */
import type { ConditionNodeData, MessageItem } from "@/lib/flow-engine/types";
import type { NodeType } from "@/lib/types/database";

export interface TemplateNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}

export interface TemplateEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
}

export type TemplateCategory = "Support" | "Sales" | "Marketing";

export interface FlowTemplate {
  id: string;
  name: string;
  description: string;
  category: TemplateCategory;
  /** What to fill in or check before publishing. */
  setup: string[];
  nodes: TemplateNode[];
  edges: TemplateEdge[];
}

// ── Building blocks ──────────────────────────────────────────────────────────

const COLUMN = 280;
const ROW = 170;

/** Column 0 is the middle of the canvas. */
function node(id: string, type: string, column: number, row: number, data: object): TemplateNode {
  return {
    id,
    type,
    position: { x: 400 + column * COLUMN, y: row * ROW },
    data: data as Record<string, unknown>,
  };
}

/** The canvas draws every action through one component, named by actionType. */
const action = (id: string, actionType: NodeType, column: number, row: number, data: object = {}) =>
  node(id, "action", column, row, { actionType, ...data });

const send = (id: string, column: number, row: number, label: string, ...messages: MessageItem[]) =>
  node(id, "sendMessage", column, row, { label, messages });

const chip = (id: string, title: string) => ({ id, title, payload: "" });

const words = (...values: string[]) =>
  values.map((value) => ({ value, matchType: "contains" as const }));

/** "a>b" connects plainly; "a.opt-x>b" leaves from that handle. */
const connect = (...specs: string[]): TemplateEdge[] =>
  specs.map((spec) => {
    const [from, target] = spec.split(">");
    const [source, sourceHandle] = from.split(".");
    return {
      id: `e-${source}-${sourceHandle ? `${sourceHandle}-` : ""}${target}`,
      source,
      target,
      ...(sourceHandle ? { sourceHandle } : {}),
    };
  });

// ── Templates ────────────────────────────────────────────────────────────────

export const FLOW_TEMPLATES: FlowTemplate[] = [
  {
    id: "faq-menu",
    name: "FAQ menu",
    description:
      "Answers the usual questions from a menu of buttons, and passes anything else to a person.",
    category: "Support",
    setup: ["Replace the [bracketed] parts of the three answers with your own details."],
    nodes: [
      node("start", "trigger", 0, 0, {
        label: "Asks for help",
        triggerType: "keyword",
        keywords: words("help", "faq", "question", "menu", "support"),
      }),
      send("menu", 0, 1, "Menu", {
        text: "Hi {{first_name|there}}! What can I help you with?",
        quickReplies: [
          chip("ship", "Shipping"),
          chip("return", "Returns"),
          chip("order", "My order"),
          chip("human", "Talk to a person"),
        ],
      }),
      send("ship", -1.5, 2, "Shipping", {
        text: "We ship within [2 working days]. Delivery takes [3 to 5 days] and costs [amount].",
      }),
      send("return", -0.5, 2, "Returns", {
        text: "You can return anything within [30 days] of delivery. Start here: [link to your returns page]",
      }),
      send("order", 0.5, 2, "My order", {
        text: "You can follow your order here: [link to your tracking page]",
      }),
      send("more", -0.5, 3, "Anything else?", {
        text: "Did that answer your question?",
        quickReplies: [
          chip("yes", "Yes, thanks"),
          chip("back", "Back to the menu"),
          chip("human", "Talk to a person"),
        ],
      }),
      send("bye", -1.5, 4, "Goodbye", { text: "Happy to help! Just write “menu” if you need me again." }),
      send("human", 1.5, 3, "Tell them", {
        text: "Sure, a colleague will answer you here as soon as possible. Feel free to describe your question already.",
      }),
      action("handoff", "humanTakeover", 1.5, 4, {
        message: "{{first_name|This person}} asked for a person from the FAQ menu.",
      }),
    ],
    edges: connect(
      "start>menu",
      "menu.opt-ship>ship",
      "menu.opt-return>return",
      "menu.opt-order>order",
      "menu.opt-human>human",
      "ship>more",
      "return>more",
      "order>more",
      "more.opt-yes>bye",
      "more.opt-back>menu",
      "more.opt-human>human",
      "human>handoff"
    ),
  },
  {
    id: "comment-link",
    name: "Comment to get the link",
    description:
      "Someone comments your keyword, gets a public reply and a DM, and receives the link after one tap.",
    category: "Marketing",
    setup: [
      "Set your own link on the button in “The link”.",
      "Choose the keyword you announce in your post, and limit the trigger to certain posts if you like.",
    ],
    nodes: [
      node("start", "trigger", 0, 0, {
        label: "Comments the keyword",
        triggerType: "comment_keyword",
        keywords: words("link", "info"),
        // One of these lines is picked at random for each comment
        replyText: "Just sent you a DM!\nCheck your DMs, it's on its way 📩\nSent! Have a look at your messages.",
        alsoMatchInDms: true,
      }),
      send("offer", 0, 1, "Private reply", {
        text: "Hi {{first_name|there}}, thanks for your interest! Tap the button and I'll send you the link.",
        buttons: [{ id: "send", title: "Send me the link", type: "postback" }],
      }),
      send("link", 0, 2, "The link", {
        text: "Here you go! Any questions? Just reply here.",
        buttons: [{ id: "open", title: "Open", type: "url", url: "https://example.com/your-link" }],
      }),
      action("tag", "addTag", 0, 3, { tagName: "comment lead" }),
    ],
    edges: connect("start>offer", "offer.opt-send>link", "link>tag"),
  },
  {
    id: "lead-capture",
    name: "Lead capture",
    description: "Asks for a name and email address, tags the contact and tells your team.",
    category: "Marketing",
    setup: [
      "Adjust the keywords and what you promise to send.",
      "To follow up automatically, replace the last step with “Enroll in Sequence”.",
    ],
    nodes: [
      node("start", "trigger", 0, 0, {
        label: "Is interested",
        triggerType: "keyword",
        keywords: words("interested", "sign up", "more info"),
      }),
      action("ask-name", "askQuestion", 0, 1, {
        question: "Great that you're interested! What's your name?",
        answerType: "text",
        saveTo: "lead name",
        timeout: 12,
        timeoutUnit: "hours",
      }),
      action("ask-email", "askQuestion", 0, 2, {
        question: "Nice to meet you, {{lead_name}}! What's the best email address to reach you?",
        answerType: "email",
        saveTo: "lead email",
        retryMessage: "That doesn't look like an email address. Could you check it?",
        maxRetries: 2,
        timeout: 12,
        timeoutUnit: "hours",
      }),
      action("tag", "addTag", 0, 3, { tagName: "lead" }),
      send("thanks", 0, 4, "Thank you", {
        text: "Thank you, {{lead_name}}! We'll be in touch at {{lead_email}}.",
      }),
      action("notify", "humanTakeover", 0, 5, {
        message: "New lead: {{lead_name}}, {{lead_email}}",
      }),
    ],
    edges: connect(
      "start>ask-name",
      "ask-name>ask-email",
      "ask-email>tag",
      "tag>thanks",
      "thanks>notify"
    ),
  },
  {
    id: "ai-support",
    name: "AI support agent",
    description:
      "Answers questions from the facts you provide, keeps the conversation going, and calls in a person when it doesn't know.",
    category: "Support",
    setup: [
      "Add an AI key in Settings.",
      "Fill in the knowledge of the AI step: the AI hands over whatever it can't find there.",
      "It starts on keywords only. Change the trigger to “Default reply” if it should answer every message.",
    ],
    nodes: [
      node("start", "trigger", 0, 0, {
        label: "Has a question",
        triggerType: "keyword",
        keywords: words("help", "question", "support", "problem", "order"),
      }),
      node("ai", "aiResponse", 0, 1, {
        label: "Answer",
        model: "openai/gpt-4o-mini",
        systemPrompt:
          "You answer customers of our business in Instagram DMs. Be friendly and brief: at most three short sentences. Reply in the customer's language. Use only the facts you were given, and never promise refunds, discounts or delivery dates.",
        temperature: 0.3,
        maxTokens: 400,
        contextMessages: 10,
        sendDirectly: true,
        knowledge:
          "What we sell: [your products]\nShipping: [time and cost]\nReturns: [your rules]\nOpening hours: [your hours]",
        handoff: true,
        handoffMessage: "Good question! I'll ask a colleague, who will answer you here.",
      }),
      action("wait", "smartDelay", 0, 2, { timeout: 12, timeoutUnit: "hours" }),
      action("done", "addTag", 1, 3, { tagName: "helped by AI" }),
    ],
    edges: connect("start>ai", "ai>wait", "wait>ai", "wait.no_reply>done"),
  },
  {
    id: "quote",
    name: "Product finder and quote",
    description:
      "Finds out what someone needs and their budget, then sends big requests to your team and smaller ones to your shop.",
    category: "Sales",
    setup: [
      "Replace the three product options and their tags with your own.",
      "Set the budget limit in the condition and the shop link in “To the shop”.",
    ],
    nodes: [
      node("start", "trigger", 0, 0, {
        label: "Asks for a price",
        triggerType: "keyword",
        keywords: words("price", "quote", "how much", "cost"),
      }),
      send("need", 0, 1, "What do you need?", {
        text: "Happy to help! What are you looking for?",
        quickReplies: [chip("a", "Option A"), chip("b", "Option B"), chip("c", "Not sure yet")],
      }),
      action("tag-a", "addTag", -1, 2, { tagName: "wants option A" }),
      action("tag-b", "addTag", 0, 2, { tagName: "wants option B" }),
      action("tag-c", "addTag", 1, 2, { tagName: "needs advice" }),
      action("budget", "askQuestion", 0, 3, {
        question: "Got it. Roughly what budget do you have in mind?",
        answerType: "number",
        saveTo: "budget",
        retryMessage: "Could you give me an amount, for example 250?",
        maxRetries: 1,
        timeout: 12,
        timeoutUnit: "hours",
      }),
      node("big", "condition", 0, 4, {
        label: "Large request?",
        logic: "and",
        conditions: [{ field: "variable", key: "budget", operator: "gt", value: "500" }],
      } satisfies ConditionNodeData & { label: string }),
      send("personal", -0.7, 5, "Personal quote", {
        text: "Thanks! A colleague will send you a personal quote here shortly.",
      }),
      action("handoff", "humanTakeover", -0.7, 6, {
        message: "Quote request from {{first_name|a customer}}, budget {{budget}}",
      }),
      send("shop", 0.7, 5, "To the shop", {
        text: "We have great options for that. Have a look, and reply here if you'd like advice.",
        buttons: [{ id: "shop", title: "See the shop", type: "url", url: "https://example.com/shop" }],
      }),
    ],
    edges: connect(
      "start>need",
      "need.opt-a>tag-a",
      "need.opt-b>tag-b",
      "need.opt-c>tag-c",
      "tag-a>budget",
      "tag-b>budget",
      "tag-c>budget",
      "budget>big",
      "big.yes>personal",
      "big.no>shop",
      "personal>handoff"
    ),
  },
  {
    id: "story-mention",
    name: "Story mention thank-you",
    description: "Thanks everyone who mentions you in their story and tags them as a fan.",
    category: "Marketing",
    setup: ["Ready to use. Change the message to sound like you."],
    nodes: [
      node("start", "trigger", 0, 0, {
        label: "Mentions you in a story",
        triggerType: "story_mention",
      }),
      send("thanks", 0, 1, "Thank you", {
        text: "Thank you so much for the mention, {{first_name|you're the best}}! 💛",
      }),
      action("tag", "addTag", 0, 2, { tagName: "mentioned us" }),
    ],
    edges: connect("start>thanks", "thanks>tag"),
  },
  {
    id: "out-of-hours",
    name: "Out-of-hours reply",
    description:
      "Tells people who write outside your opening hours when to expect an answer. Stays silent while you're open.",
    category: "Support",
    setup: [
      "Set your business hours in Settings; without them you count as always open.",
      "Replace the [bracketed] time in the message.",
    ],
    nodes: [
      node("start", "trigger", 0, 0, {
        label: "Any message",
        triggerType: "default",
        cooldownHours: 4,
      }),
      node("open", "condition", 0, 1, {
        label: "Are we open?",
        logic: "and",
        conditions: [{ field: "business_hours", operator: "equals", value: "true" }],
      } satisfies ConditionNodeData & { label: string }),
      send("closed", 0.7, 2, "We're closed", {
        text: "Thanks for your message! We're closed right now and will reply from [9:00 tomorrow]. Leave your question here so we can start with it.",
      }),
      action("tag", "addTag", 0.7, 3, { tagName: "wrote out of hours" }),
    ],
    edges: connect("start>open", "open.no>closed", "closed>tag"),
  },
];

