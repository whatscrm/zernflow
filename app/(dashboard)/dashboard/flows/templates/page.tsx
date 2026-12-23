import { getWorkspace } from "@/lib/workspace";
import { TemplatesView } from "./templates-view";

export default async function TemplatesPage() {
  await getWorkspace(); // Redirects visitors without a workspace

  return <TemplatesView />;
}
