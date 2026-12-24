"use client";

import { useContext } from "react";
import { Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { slugify } from "@/lib/flow-engine/graph";
import { splitPaths } from "../graph-utils";
import { EnrollSequencePanel, RowSelect } from "./EnrollSequencePanel";
import {
  DurationInput,
  Field,
  InfoBox,
  SuggestInput,
  Toggle,
  VariableTextarea,
  inputClass,
} from "./fields";
import { FlowContext, useBuilderRows } from "./use-builder-rows";

interface ActionPanelData {
  tagName?: string;
  fieldSlug?: string;
  value?: string;
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: string;
  responseVariable?: string;
  flowId?: string;
  returnAfter?: boolean;
  message?: string;
  note?: string;
  text?: string;
  imageUrl?: string;
  timeout?: number;
  timeoutUnit?: string;
  question?: string;
  answerType?: string;
  saveTo?: string;
  retryMessage?: string;
  maxRetries?: number;
  [key: string]: unknown;
}

interface SubPanelProps {
  data: ActionPanelData;
  onChange: (data: Record<string, unknown>) => void;
  variables: string[];
}

export function ActionPanel({
  actionType,
  ...props
}: {
  actionType: string;
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
  variables: string[];
}) {
  switch (actionType) {
    case "addTag":
    case "removeTag":
      return <TagConfig {...props} isAdd={actionType === "addTag"} />;
    case "setCustomField":
      return <SetFieldConfig {...props} />;
    case "askQuestion":
      return <AskQuestionConfig {...props} />;
    case "httpRequest":
      return <HttpRequestConfig {...props} />;
    case "goToFlow":
      return <GoToFlowConfig {...props} />;
    case "subscribe":
      return (
        <InfoBox title="Subscribe Contact">
          The contact will receive broadcasts and sequences again.
        </InfoBox>
      );
    case "unsubscribe":
      return (
        <InfoBox title="Unsubscribe Contact">
          The contact stops receiving broadcasts, sequences and automatic replies they did not ask
          for.
        </InfoBox>
      );
    case "humanTakeover":
      return <HumanTakeoverConfig {...props} />;
    case "sendToCrm":
      return <SendToCrmConfig {...props} />;
    case "commentReply":
    case "privateReply":
      return <CommentReplyConfig {...props} isPrivate={actionType === "privateReply"} />;
    case "abSplit":
      return <ABSplitConfig {...props} />;
    case "smartDelay":
      return <SmartDelayConfig {...props} />;
    case "enrollSequence":
      return <EnrollSequencePanel {...props} />;
    default:
      return (
        <p className="text-sm text-muted-foreground">
          No configuration available for this action type.
        </p>
      );
  }
}

function TagConfig({ data, onChange, isAdd }: SubPanelProps & { isAdd: boolean }) {
  const { rows: tags } = useBuilderRows("tags");
  return (
    <Field
      label="Tag Name"
      hint={
        isAdd
          ? "Added to the contact at this step. A new tag is created automatically."
          : "Removed from the contact at this step."
      }
    >
      <SuggestInput
        value={data.tagName || ""}
        onChange={(tagName) => onChange({ ...data, tagName })}
        suggestions={tags.map((t) => t.name ?? "")}
        placeholder="Enter tag name..."
      />
    </Field>
  );
}

function FieldNameInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { rows: fields } = useBuilderRows("custom_field_definitions");
  return (
    <SuggestInput
      value={value}
      onChange={onChange}
      suggestions={fields.map((f) => f.slug ?? "")}
      placeholder="e.g. favorite_color"
    />
  );
}

const fieldHint = (name: string | undefined) =>
  slugify(name ?? "")
    ? `Later steps read it as {{${slugify(name!)}}}. A new field is created automatically.`
    : "Pick a custom field or type a new name.";

function SetFieldConfig({ data, onChange, variables }: SubPanelProps) {
  return (
    <div className="space-y-4">
      <Field label="Field Name" hint={fieldHint(data.fieldSlug)}>
        <FieldNameInput
          value={data.fieldSlug || ""}
          onChange={(fieldSlug) => onChange({ ...data, fieldSlug })}
        />
      </Field>
      <Field label="Value">
        <VariableTextarea
          value={data.value || ""}
          onChange={(value) => onChange({ ...data, value })}
          variables={variables}
          placeholder="Value or {{variable}}"
          rows={2}
        />
      </Field>
    </div>
  );
}

function AskQuestionConfig({ data, onChange, variables }: SubPanelProps) {
  const type = data.answerType || "text";
  return (
    <div className="space-y-4">
      <Field label="Question" hint="The flow waits here until the contact answers.">
        <VariableTextarea
          value={data.question || ""}
          onChange={(question) => onChange({ ...data, question })}
          variables={variables}
          placeholder="What's your email address?"
        />
      </Field>
      <Field label="Answer must be">
        <select
          value={type}
          onChange={(e) => onChange({ ...data, answerType: e.target.value })}
          className={inputClass}
        >
          <option value="text">Any text</option>
          <option value="email">An email address</option>
          <option value="phone">A phone number</option>
          <option value="number">A number</option>
        </select>
      </Field>
      <Field label="Save answer to field (optional)" hint={fieldHint(data.saveTo)}>
        <FieldNameInput
          value={data.saveTo || ""}
          onChange={(saveTo) => onChange({ ...data, saveTo })}
        />
      </Field>
      {type !== "text" && (
        <>
          <Field label="If the answer is not valid, send">
            <textarea
              value={data.retryMessage || ""}
              onChange={(e) => onChange({ ...data, retryMessage: e.target.value })}
              placeholder="Leave empty to repeat the question"
              rows={2}
              className={cn(inputClass, "resize-y")}
            />
          </Field>
          <Field label="Ask again at most">
            <select
              value={data.maxRetries ?? 2}
              onChange={(e) => onChange({ ...data, maxRetries: Number(e.target.value) })}
              className={inputClass}
            >
              {[0, 1, 2, 3, 5].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? "Don't ask again" : n === 1 ? "1 time" : `${n} times`}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
      <Field
        label="Stop waiting after"
        hint={'Then, or after too many invalid answers, the "No (valid) answer" path runs. If it isn\'t connected, the flow ends.'}
      >
        <DurationInput
          amount={data.timeout}
          unit={data.timeoutUnit || "hours"}
          onChange={(timeout, timeoutUnit) => onChange({ ...data, timeout, timeoutUnit })}
        />
      </Field>
    </div>
  );
}

function HttpRequestConfig({ data, onChange }: SubPanelProps) {
  const headers = data.headers || {};
  const headerEntries = Object.entries(headers);

  const addHeader = () => {
    if ("" in headers) return;
    onChange({ ...data, headers: { ...headers, "": "" } });
  };

  const updateHeaderKey = (oldKey: string, newKey: string) => {
      const newHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) {
        newHeaders[k === oldKey ? newKey : k] = v;
      }
      onChange({ ...data, headers: newHeaders });
    };

  const updateHeaderValue = (key: string, value: string) => {
      onChange({ ...data, headers: { ...headers, [key]: value } });
    };

  const removeHeader = (key: string) => {
      const newHeaders = { ...headers };
      delete newHeaders[key];
      onChange({ ...data, headers: Object.keys(newHeaders).length > 0 ? newHeaders : undefined });
    };

  return (
    <div className="space-y-4">
      {/* Method + URL */}
      <div>
        <label className="mb-2 block text-xs font-semibold text-foreground">
          Request
        </label>
        <div className="flex gap-2">
          <select
            value={data.method || "GET"}
            onChange={(e) => onChange({ ...data, method: e.target.value })}
            className="rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="GET">GET</option>
            <option value="POST">POST</option>
            <option value="PUT">PUT</option>
            <option value="PATCH">PATCH</option>
            <option value="DELETE">DELETE</option>
          </select>
          <input
            type="text"
            value={data.url || ""}
            onChange={(e) => onChange({ ...data, url: e.target.value })}
            placeholder="https://api.example.com/webhook"
            className="min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      </div>

      {/* Headers */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <label className="text-xs font-semibold text-foreground">Headers</label>
          <button
            type="button"
            onClick={addHeader}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted"
          >
            <Plus className="h-3 w-3" />
            Add
          </button>
        </div>
        {headerEntries.map(([key, value], i) => (
          <div key={i} className="mb-2 flex items-center gap-2">
            <input
              type="text"
              value={key}
              onChange={(e) => updateHeaderKey(key, e.target.value)}
              placeholder="Key"
              className="min-w-0 flex-1 rounded border border-border bg-card px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <input
              type="text"
              value={value}
              onChange={(e) => updateHeaderValue(key, e.target.value)}
              placeholder="Value"
              className="min-w-0 flex-1 rounded border border-border bg-card px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <button
              type="button"
              onClick={() => removeHeader(key)}
              className="rounded p-1 text-muted-foreground/60 hover:bg-muted hover:text-muted-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
      </div>

      {/* Body */}
      {(data.method ?? "GET") !== "GET" && (
        <div>
          <label className="mb-2 block text-xs font-semibold text-foreground">
            Request Body (JSON)
          </label>
          <textarea
            value={data.body || ""}
            onChange={(e) => onChange({ ...data, body: e.target.value })}
            placeholder='{"key": "{{variable}}"}'
            rows={4}
            className="w-full resize-none rounded-lg border border-border bg-card px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      )}

      {/* Response Variable */}
      <div>
        <label className="mb-2 block text-xs font-semibold text-foreground">
          Save response to variable
        </label>
        <input
          type="text"
          value={data.responseVariable || ""}
          onChange={(e) => onChange({ ...data, responseVariable: e.target.value.trim() })}
          placeholder="e.g. api_response"
          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
        />
        <p className="mt-1.5 text-xs text-muted-foreground">
          Optional. Later steps read it as {"{{name.field}}"}. The status code is always in{" "}
          {"{{http_status}}"} (0 when the request failed).
        </p>
      </div>
    </div>
  );
}

function ABSplitConfig({ data, onChange }: SubPanelProps) {
  const paths = splitPaths(data);

  const totalWeight = paths.reduce((sum, p) => sum + p.weight, 0);

  const updatePath = (index: number, updated: { name: string; weight: number }) => {
      const newPaths = [...paths];
      newPaths[index] = updated;
      onChange({ ...data, paths: newPaths });
    };

  const addPath = () => {
    onChange({ ...data, paths: [...paths, { name: paths.length < 26 ? String.fromCharCode(65 + paths.length) : `Path ${paths.length + 1}`, weight: 0 }] });
  };

  const removePath = (index: number) => {
      if (paths.length <= 2) return;
      onChange({ ...data, paths: paths.filter((_, i) => i !== index) });
    };

  const distributeEvenly = () => {
    const evenWeight = Math.floor(100 / paths.length);
    const remainder = 100 - evenWeight * paths.length;
    const newPaths = paths.map((p, i) => ({
      ...p,
      weight: evenWeight + (i === 0 ? remainder : 0),
    }));
    onChange({ ...data, paths: newPaths });
  };

  return (
    <div className="space-y-4">
      {/* Distribution bar */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <label className="text-xs font-semibold text-foreground">
            Traffic Distribution
          </label>
          <button
            type="button"
            onClick={distributeEvenly}
            className="text-[11px] font-medium text-muted-foreground hover:text-foreground"
          >
            Distribute evenly
          </button>
        </div>
        <div className="flex h-3 overflow-hidden rounded-full bg-muted">
          {paths.map((path, i) => {
            const colors = [
              "bg-blue-500",
              "bg-emerald-500",
              "bg-amber-500",
              "bg-purple-500",
              "bg-rose-500",
            ];
            return (
              <div
                key={i}
                className={cn("transition-all", colors[i % colors.length])}
                style={{ width: `${totalWeight > 0 ? (path.weight / totalWeight) * 100 : 0}%` }}
              />
            );
          })}
        </div>
        {totalWeight !== 100 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            The total is {totalWeight}, so contacts are shared out in proportion.
          </p>
        )}
      </div>

      {/* Paths */}
      <div className="space-y-2">
        {paths.map((path, index) => {
          const colors = [
            "border-l-blue-500",
            "border-l-emerald-500",
            "border-l-amber-500",
            "border-l-purple-500",
            "border-l-rose-500",
          ];
          return (
            <div
              key={index}
              className={cn(
                "flex items-center gap-2 rounded-lg border border-border border-l-4 bg-card p-3",
                colors[index % colors.length]
              )}
            >
              <input
                type="text"
                value={path.name}
                onChange={(e) => updatePath(index, { ...path, name: e.target.value })}
                className="w-16 rounded border border-border bg-muted px-2 py-1.5 text-xs font-medium text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              />
              <input
                type="range"
                min={0}
                max={100}
                value={path.weight}
                onChange={(e) =>
                  updatePath(index, { ...path, weight: parseInt(e.target.value) })
                }
                className="min-w-0 flex-1 accent-muted-foreground"
              />
              <span className="w-10 text-right text-xs font-semibold text-foreground">
                {path.weight}%
              </span>
              {paths.length > 2 && (
                <button
                  type="button"
                  onClick={() => removePath(index)}
                  className="rounded p-1 text-muted-foreground/60 hover:bg-muted hover:text-muted-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <button
          type="button"
          onClick={addPath}
          className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border py-2 text-xs font-medium text-muted-foreground transition-colors hover:border-muted-foreground hover:text-muted-foreground"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Path
        </button>
    </div>
  );
}

function GoToFlowConfig({ data, onChange }: SubPanelProps) {
  const { flowId } = useContext(FlowContext);
  return (
    <div className="space-y-4">
      <Field label="Target Flow" hint="Only published flows run.">
        <RowSelect
          table="flows"
          noun="flow"
          exclude={flowId}
          value={data.flowId || ""}
          onChange={(id, flowName) => onChange({ ...data, flowId: id, flowName })}
        />
      </Field>
      <Toggle
        checked={data.returnAfter || false}
        onChange={(returnAfter) => onChange({ ...data, returnAfter })}
        label="Return after"
        description="Continue with the next step here once the other flow has finished"
      />
    </div>
  );
}

function HumanTakeoverConfig({ data, onChange, variables }: SubPanelProps) {
  return (
    <div className="space-y-4">
      <InfoBox title="Hand off to a human agent">
        Automation stops for this conversation until a teammate resumes it in the inbox.
      </InfoBox>
      <Field
        label="Internal note (optional)"
        hint="Only your team sees this. To tell the customer, add a Send Message step before this one."
      >
        <VariableTextarea
          value={data.message || ""}
          onChange={(message) => onChange({ ...data, message })}
          variables={variables}
          placeholder="Add context for the agent..."
        />
      </Field>
    </div>
  );
}

function SendToCrmConfig({ data, onChange, variables }: SubPanelProps) {
  return (
    <div className="space-y-4">
      <InfoBox title="Send this contact to the CRM as a lead">
        Use it at the end of a flow that shows this is a prospective studio, not a guest or an
        existing customer. Nothing is sent while the CRM is not connected.
      </InfoBox>
      <Field label="Note for sales (optional)">
        <VariableTextarea
          value={data.note || ""}
          onChange={(note) => onChange({ ...data, note })}
          variables={variables}
          placeholder="Interested in {{answer}}"
        />
      </Field>
    </div>
  );
}

function CommentReplyConfig({
  data,
  onChange,
  variables,
  isPrivate,
}: SubPanelProps & { isPrivate: boolean }) {
  return (
    <div className="space-y-4">
      <InfoBox title={isPrivate ? "Private Reply" : "Comment Reply"}>
        {isPrivate
          ? "Sends a DM to the person who commented. Instagram allows one per comment, within 7 days; after that they must answer first."
          : "Posts a public reply under the comment."}{" "}
        Works only in flows started by a comment.
      </InfoBox>
      <Field
        label="Text"
        hint={
          isPrivate
            ? undefined
            : "Write one version per line; one is picked at random, so your replies don't all look the same."
        }
      >
        <VariableTextarea
          value={data.text || ""}
          onChange={(text) => onChange({ ...data, text })}
          variables={variables}
          placeholder={
            isPrivate ? "Hi {{commenter_name|there}}, here is the link..." : "Sent you a DM!\nCheck your inbox!"
          }
        />
      </Field>
      {isPrivate && (
        <Field label="Image URL (optional)">
          <input
            type="text"
            value={data.imageUrl || ""}
            onChange={(e) => onChange({ ...data, imageUrl: e.target.value || undefined })}
            placeholder="https://example.com/image.png"
            className={inputClass}
          />
        </Field>
      )}
    </div>
  );
}

function SmartDelayConfig({ data, onChange }: SubPanelProps) {
  return (
    <div className="space-y-4">
      <InfoBox title="Smart Delay">
        Waits for the contact to reply. A reply follows the &ldquo;Replied&rdquo; path.
      </InfoBox>
      <Field
        label="Stop waiting after"
        hint={
          data.timeout
            ? 'Then the "No reply in time" path runs. If it isn\'t connected, the flow goes on along "Replied".'
            : "Without a time limit the flow waits until they reply."
        }
      >
        <DurationInput
          amount={data.timeout}
          unit={data.timeoutUnit || "hours"}
          onChange={(timeout, timeoutUnit) => onChange({ ...data, timeout, timeoutUnit })}
        />
      </Field>
    </div>
  );
}
