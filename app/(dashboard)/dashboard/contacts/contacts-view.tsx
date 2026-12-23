"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import {
  Search,
  Users,
  Mail,
  Calendar,
  CheckCircle,
  XCircle,
  Filter,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  SegmentBuilder,
  createEmptyFilter,
  type SegmentFilter,
} from "@/components/segment-builder";
import { segmentProblem } from "@/lib/segments";
import type { Database } from "@/lib/types/database";
import { findSegmentContacts } from "./actions";
import { CONTACTS_PER_PAGE, type ContactWithTags } from "./shared";

type Tag = Database["public"]["Tables"]["tags"]["Row"];
function formatDate(dateStr: string | null): string {
  if (!dateStr) return "Never";
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

interface ContactPage {
  contacts: ContactWithTags[];
  total: number;
}

interface Query {
  search: string;
  tag: Tag | null;
  /** The applied segment, not the one being edited. */
  segment: SegmentFilter | null;
  offset: number;
}

async function fetchContacts(query: Query): Promise<ContactPage> {
  if (query.segment) {
    const result = await findSegmentContacts({
      filter: query.segment,
      search: query.search,
      tagId: query.tag?.id,
      offset: query.offset,
    });
    if ("error" in result) throw new Error(result.error);
    return result;
  }
  const params = new URLSearchParams({
    limit: String(CONTACTS_PER_PAGE),
    offset: String(query.offset),
  });
  if (query.search.trim()) params.set("search", query.search.trim());
  if (query.tag) params.set("tag", query.tag.name);
  const res = await fetch(`/api/v1/contacts?${params}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Contacts could not be loaded");
  return { contacts: data.contacts, total: data.total ?? 0 };
}

export function ContactsView({
  firstPage,
  tags,
  workspaceId,
}: {
  firstPage: ContactPage;
  tags: Tag[];
  workspaceId: string;
}) {
  const [query, setQuery] = useState<Query>({
    search: "",
    tag: null,
    segment: null,
    offset: 0,
  });
  const [{ contacts, total }, setPage] = useState(firstPage);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSegmentBuilder, setShowSegmentBuilder] = useState(false);
  const [segmentFilter, setSegmentFilter] = useState<SegmentFilter>(
    createEmptyFilter()
  );
  const requestRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** Changes the query and loads its results; a new filter starts at page one. */
  function updateQuery(change: Partial<Query>, delay = 0) {
    const next = { ...query, offset: 0, ...change };
    setQuery(next);
    setLoading(true);
    setError(null);
    const request = ++requestRef.current;
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      try {
        const page = await fetchContacts(next);
        if (request === requestRef.current) setPage(page);
      } catch (err) {
        if (request !== requestRef.current) return;
        setError(err instanceof Error ? err.message : "Contacts could not be loaded");
      } finally {
        if (request === requestRef.current) setLoading(false);
      }
    }, delay);
  }

  function applySegment() {
    const problem = segmentProblem(segmentFilter);
    if (problem) {
      setError(problem);
      return;
    }
    updateQuery({ segment: segmentFilter });
  }

  function clearSegment() {
    setSegmentFilter(createEmptyFilter());
    if (query.segment) updateQuery({ segment: null });
    else setError(null);
  }

  const filtering = !!query.search.trim() || !!query.tag || !!query.segment;
  const selectedTagId = query.tag?.id ?? null;

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-b border-border px-8 py-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold">Contacts</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {total} contact{total !== 1 ? "s" : ""}{" "}
              {filtering ? "found" : "in your workspace"}
            </p>
          </div>
        </div>

        {/* Search and filters */}
        <div className="mt-4 flex items-center gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search by name or email..."
              value={query.search}
              onChange={(e) => updateQuery({ search: e.target.value }, 300)}
              className="w-full rounded-lg border border-input bg-background py-2 pl-9 pr-3 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          <button
            onClick={() => setShowSegmentBuilder(!showSegmentBuilder)}
            className={cn(
              "inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
              showSegmentBuilder || query.segment
                ? "border-primary bg-primary/10 text-primary"
                : "border-input text-muted-foreground hover:bg-accent hover:text-foreground"
            )}
          >
            <Filter className="h-4 w-4" />
            Segment{query.segment ? " (applied)" : ""}
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 transition-transform",
                showSegmentBuilder && "rotate-180"
              )}
            />
          </button>
        </div>

        {/* Segment builder */}
        {showSegmentBuilder && (
          <div className="mt-4">
            <SegmentBuilder
              value={segmentFilter}
              onChange={setSegmentFilter}
              workspaceId={workspaceId}
            />
            <div className="mt-3 flex items-center gap-2">
              <button
                onClick={applySegment}
                disabled={loading}
                className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                Apply segment
              </button>
              <button
                onClick={clearSegment}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {/* Tag pills */}
        {tags.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            <button
              onClick={() => updateQuery({ tag: null })}
              className={cn(
                "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                selectedTagId === null
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:bg-accent"
              )}
            >
              All
            </button>
            {tags.map((tag) => (
              <button
                key={tag.id}
                onClick={() =>
                  updateQuery({ tag: tag.id === selectedTagId ? null : tag })
                }
                className={cn(
                  "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                  selectedTagId === tag.id
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-accent"
                )}
                style={
                  tag.color && selectedTagId !== tag.id
                    ? {
                        backgroundColor: `${tag.color}20`,
                        color: tag.color,
                      }
                    : undefined
                }
              >
                {tag.name}
              </button>
            ))}
          </div>
        )}
        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
      </div>

      {/* Table */}
      <div
        className={cn("flex-1 overflow-auto transition-opacity", loading && "opacity-60")}
        aria-busy={loading}
      >
        {contacts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20">
            <Users className="h-10 w-10 text-muted-foreground/40" />
            <p className="mt-3 text-sm font-medium text-muted-foreground">
              No contacts found
            </p>
            <p className="mt-1 text-xs text-muted-foreground/70">
              {filtering
                ? "Try a different search, tag or segment"
                : "Contacts are created automatically when someone messages your channels"}
            </p>
          </div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left">
                <th className="px-8 py-3 text-xs font-medium uppercase text-muted-foreground">
                  Name
                </th>
                <th className="px-4 py-3 text-xs font-medium uppercase text-muted-foreground">
                  Email
                </th>
                <th className="px-4 py-3 text-xs font-medium uppercase text-muted-foreground">
                  Last Interaction
                </th>
                <th className="px-4 py-3 text-xs font-medium uppercase text-muted-foreground">
                  Tags
                </th>
                <th className="px-4 py-3 text-xs font-medium uppercase text-muted-foreground">
                  Subscribed
                </th>
              </tr>
            </thead>
            <tbody>
              {contacts.map((contact) => {
                const contactTags = contact.contact_tags
                  .map((ct) => ct.tags)
                  .filter((tag) => tag !== null);

                return (
                  <tr
                    key={contact.id}
                    className="border-b border-border transition-colors hover:bg-accent/50"
                  >
                    <td className="px-8 py-3">
                      <Link
                        href={`/dashboard/contacts/${contact.id}`}
                        className="flex items-center gap-3"
                      >
                        <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
                          {contact.avatar_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={contact.avatar_url}
                              alt={contact.display_name || "Contact"}
                              className="h-8 w-8 rounded-full object-cover"
                            />
                          ) : (
                            contact.display_name?.[0]?.toUpperCase() ?? "?"
                          )}
                        </div>
                        <span className="text-sm font-medium hover:underline">
                          {contact.display_name ?? "Unknown"}
                        </span>
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      {contact.email ? (
                        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <Mail className="h-3 w-3" />
                          {contact.email}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground/50">
                          No email
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                        <Calendar className="h-3 w-3" />
                        {formatDate(contact.last_interaction_at)}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {contactTags.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {contactTags.slice(0, 3).map((tag) => (
                            <span
                              key={tag.id}
                              className="inline-flex rounded-full border border-border px-2 py-0.5 text-[10px] font-medium"
                              style={
                                tag.color
                                  ? {
                                      backgroundColor: `${tag.color}20`,
                                      borderColor: `${tag.color}40`,
                                      color: tag.color,
                                    }
                                  : undefined
                              }
                            >
                              {tag.name}
                            </span>
                          ))}
                          {contactTags.length > 3 && (
                            <span className="text-[10px] text-muted-foreground">
                              +{contactTags.length - 3}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground/50">
                          No tags
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {contact.is_subscribed ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-green-600">
                          <CheckCircle className="h-3.5 w-3.5" />
                          Yes
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                          <XCircle className="h-3.5 w-3.5" />
                          No
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      {(total > CONTACTS_PER_PAGE || query.offset > 0) && (
        <div className="flex items-center justify-between border-t border-border px-8 py-3 text-sm text-muted-foreground">
          <span className="flex items-center gap-2">
            {contacts.length > 0
              ? `${query.offset + 1}–${query.offset + contacts.length} of ${total}`
              : `0 of ${total}`}
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() =>
                updateQuery({ offset: Math.max(0, query.offset - CONTACTS_PER_PAGE) })
              }
              disabled={loading || query.offset === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-input px-3 py-1.5 font-medium hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <ChevronLeft className="h-4 w-4" />
              Previous
            </button>
            <button
              onClick={() => updateQuery({ offset: query.offset + CONTACTS_PER_PAGE })}
              disabled={loading || query.offset + CONTACTS_PER_PAGE >= total}
              className="inline-flex items-center gap-1 rounded-lg border border-input px-3 py-1.5 font-medium hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              Next
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
