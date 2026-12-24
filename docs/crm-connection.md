# Connecting ZernFlow to the CRM

ZernFlow handles Instagram: comments, DMs, flows, live chat. The CRM (admin app and users-service) handles people and sales: leads, pipelines, owners, follow-ups. This is the contract between them, version 1.

ZernFlow's side is built and off. It stays off until all three settings below are present. The CRM's side is proposed here and is built by the CRM's own team.

## Rules both sides keep

- A lead is a prospective studio that a teammate sent, or that completed a flow containing **Send to CRM**. Nobody else is sent, and guests stay out. Existing studios are refused by the CRM when the email or phone matches one; a matching handle alone is only a possible match for a person to confirm.
- ZernFlow has no pipelines, lead owners or follow-up dates. The CRM has no message texts, only one summary per conversation.
- STOP on Instagram ends Instagram automation and marketing. It is a channel opt-out, not do-not-contact.
- ZernFlow never reads or writes the CRM's database, and never uses an admin's login.

## Transport

One route, `POST`, JSON, server to server. The route has its own key, used by nothing else.

| ZernFlow setting (environment variable) | Meaning |
|---|---|
| `CRM_ROUTE_URL` | Full https address of the route, for example `https://.../crm/internal/instagram` |
| `CRM_ROUTE_KEY` | The key, sent as `X-Internal-Auth` |
| `CRM_WORKSPACE_ID` | The one ZernFlow workspace that is connected. Others never send anything |

ZernFlow does not follow redirects. Every body has `v: 1`, `type` and `requestId` (uuid v4).

**Retries.** A repeated `requestId` must return the first result and change nothing. ZernFlow retries on no answer, 408, 409, 425, 429, 5xx, and on 401, 403 and 404 (a route or key that is not in place yet), with growing pauses for about three days. 400 and 422 are final.

**Errors** are `{ code, message }`. `message` may be shown to a teammate, so it holds no contact data.

## Who the person is

Every request carries `identity`:

```json
{
  "platform": "INSTAGRAM",
  "accountRef": "Zernio's id of our connected account",
  "accountHandle": "ourbrand",
  "senderId": "Instagram's id for this person, as seen by our account",
  "handle": "their_handle"
}
```

Match on `accountRef` + `senderId` only, in a unique record that points to the lead. `handle` may be null and can change or be taken over by someone else, so it is a hint for a person to review, never a reason to merge.

`accountRef` is Zernio's id, not Instagram's. If the account is disconnected and connected again it might change; `accountHandle` is there so an admin can recognise that case.

## Requests

### `LEAD_SEND`

```json
{
  "v": 1, "type": "LEAD_SEND", "requestId": "...", "identity": {},
  "person": {
    "name": "Ana Silva", "businessName": null, "email": null, "phone": null, "country": null
  },
  "source": { "kind": "TEAMMATE", "teammateEmail": "x@example.com", "flowName": null },
  "note": "Wants 3 photographers for a wedding fair",
  "marketingOptOut": false,
  "conversation": {
    "ref": "ZernFlow conversation id",
    "url": "https://.../dashboard/inbox?conversation=...",
    "direction": "INBOUND",
    "summary": "...",
    "lastMessageAt": "2026-12-24T10:00:00.000Z"
  }
}
```

`source.kind` is `TEAMMATE` or `FLOW`. `name` is never empty: it falls back to the handle. `email`, `phone` and `country` are as the person typed them, so the CRM normalises them and drops what is not valid instead of refusing the lead. `direction` is null when ZernFlow can't tell who started.

- Known identity: update empty fields only, never overwrite what an admin entered.
- New identity: create the lead, even if email, phone or handle match another one. Flag those for an admin instead of merging. An email or phone that is already in use is left off the new lead, because it is only what somebody typed in a chat. That is still a 200 with `created: true`, plus an entry in `warnings`.
- Log the conversation as below. The CRM chooses pipeline, stage and owner.
- `teammateEmail` is matched to an admin account to record who sent the lead. If it matches nobody, or `kind` is `FLOW`, the lead goes to a default owner set in the CRM. That is not an error.

`200 { "leadId": "...", "leadUrl": "https://..." | null, "created": true, "warnings": ["EMAIL_IN_USE"] }`
`warnings` is optional and never says whose it is. ZernFlow does not need it; the CRM flags the possible match for an admin.

Final answers, all 422. ZernFlow shows the teammate the message and stops:

| Code | Meaning |
|---|---|
| `ERASED` | The person asked for erasure |
| `IS_STUDIO` | The email or phone belongs to an existing studio |
| `DO_NOT_CONTACT` | The email, phone or Instagram id is on the block list |

`conversation.url` is always https on one fixed ZernFlow host. That host is `zernflow-xi.vercel.app`, and the CRM refuses any other. `NEXT_PUBLIC_APP_URL` must be set to `https://zernflow-xi.vercel.app` in production, because the links are built from it.

### `CONVERSATION_SUMMARY`

`{ v, type, requestId, identity, conversation }`. Sent when a linked chat has been quiet for six hours after new messages.

One interaction row per `conversation.ref`: create it, or replace its text. Type `INSTAGRAM`, `system: true`, plus the direction. The CRM leaves these rows out of admins' KPIs itself, as `system: true` alone does not. `200 {}`. `422 { "code": "NOT_LINKED" }` or `ERASED` ends it.

### `MARKETING_PREFERENCE`

`{ v, type, requestId, identity, "channel": "INSTAGRAM", "optedOut": true, "at": "ISO time" }`. Sent for linked people when they write STOP or START, or a teammate changes it. ZernFlow has already applied it. Ignore one whose `at` is older than what is stored. `200 {}`.

### `CONTACT_CHECK`

`{ v, type, requestId, identity }`. Asked right before every automatic Instagram message that is not a direct answer: broadcasts, sequences, delayed steps. Must store nothing.

`200 { "allowed": true }` or `200 { "allowed": false, "reason": "DO_NOT_CONTACT" | "ERASED" }`. An unknown person is allowed.

ZernFlow waits three seconds. Without a clear answer it holds the message and asks again later; if the 24-hour window closes meanwhile, the message is dropped. Answers to someone who just wrote, and messages typed by a teammate, are not checked.

## Erasure

`ERASED`, on any request, ends the link and ZernFlow sends the CRM nothing more about that person. The CRM has no outgoing events, so ZernFlow learns of an erasure only from an answer.

ZernFlow does not delete its own copy (contact, messages, notes) automatically. Removing it is a separate, manual step.

## What the CRM side needs

1. The route, its own key, and a request log for repeats.
2. The unique identity record.
3. An Instagram key in the block list, written by do-not-contact and erasure, so an erased person can't be added again. Erasure removes the identity record's readable fields and keeps the block key.
4. An **Open Instagram chat** link on the lead page, from `conversation.url`. Plain link, new tab, not embedded. The admin needs a ZernFlow login.
5. Its own switch, off by default.
