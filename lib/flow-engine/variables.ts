export type Variables = Record<string, unknown>;

// {{name}}, {{api.items.title}}, {{first_name|there}}
const TOKEN = /\{\{\s*([\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)\s*(?:\|([^{}]*))?\}\}/gu;

export function resolvePath(variables: Variables, path: string): unknown {
  let value: unknown = variables;
  for (const key of path.split(".")) {
    if (typeof value !== "object" || value === null) return undefined;
    if (!Object.prototype.hasOwnProperty.call(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/**
 * Fills in {{variables}}. An unknown one becomes its fallback text or nothing:
 * a customer must never receive a literal "{{first_name}}".
 */
export function interpolate(
  text: string,
  variables: Variables,
  encode: (value: string, isObject: boolean) => string = (v) => v
): string {
  return text.replace(TOKEN, (_token, path: string, fallback: string | undefined) => {
    const value = resolvePath(variables, path);
    if (value === null || value === undefined || value === "") {
      return encode((fallback ?? "").trim(), false);
    }
    return typeof value === "object"
      ? encode(JSON.stringify(value), true)
      : encode(String(value), false);
  });
}

/** Interpolates every string inside a message (text, titles, links, image URLs). */
export function interpolateDeep<T>(value: T, variables: Variables): T {
  if (typeof value === "string") return interpolate(value, variables) as T;
  if (Array.isArray(value)) return value.map((v) => interpolateDeep(v, variables)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, interpolateDeep(v, variables)])
    ) as T;
  }
  return value;
}

/** Customer text inside a URL must not be able to add parameters or change the path. */
export function interpolateUrl(url: string, variables: Variables): string {
  const wholeVariable = /^\s*\{\{[^{}]+\}\}/.test(url);
  return interpolate(url, variables, wholeVariable ? undefined : (v) => encodeURIComponent(v)).trim();
}

/** Escapes strings so a quote in a customer's message cannot break the JSON body. */
export function interpolateJson(body: string, variables: Variables): string {
  return interpolate(body, variables, (v, isObject) =>
    isObject ? v : JSON.stringify(v).slice(1, -1)
  );
}

export function firstNameOf(displayName: string | null | undefined): string | undefined {
  const first = displayName?.trim().split(/\s+/)[0];
  // Fallback display names are raw platform ids or handles, not names.
  if (!first || !/^\p{L}[\p{L}\p{M}'’.-]*$/u.test(first)) return undefined;
  return first;
}
