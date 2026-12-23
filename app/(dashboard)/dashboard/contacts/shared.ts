import type { Database } from "@/lib/types/database";

export const CONTACTS_PER_PAGE = 50;
export const CONTACT_COLUMNS = "*, contact_tags(tag_id, tags(id, name, color))";

export type ContactWithTags = Database["public"]["Tables"]["contacts"]["Row"] & {
  contact_tags: {
    tag_id: string;
    tags: { id: string; name: string; color: string | null } | null;
  }[];
};
