/**
 * Which root routes need a signed-in user, and the path to come back to after login.
 * Pure; unit-tested in scripts/test-auth-return.mjs.
 */

/** Root Stack routes a signed-out visitor may open. (tabs) has its own guard. */
const OPEN_ROUTES = new Set([
  'index',
  '(auth)',
  '(tabs)',
  'join/[code]',
  'join/index',
  'forgot-password',
  'reset-password',
  '+not-found',
  '_sitemap',
]);

export function needsSignedInUser(routeName: string): boolean {
  return !OPEN_ROUTES.has(routeName);
}

type RouteParams = Readonly<Record<string, unknown>> | undefined;

function paramText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

/**
 * Builds the URL of a route from its file name and params:
 * ("groups/[id]", {id: "g1", tab: "x"}) -> "/groups/g1?tab=x". Params that fill a [segment]
 * go in the path; other plain params become the query string.
 */
export function returnPathFor(routeName: string, params: RouteParams): string {
  const used = new Set<string>();
  const segments = routeName
    .split('/')
    .filter((segment) => segment !== 'index' && !/^\(.*\)$/.test(segment))
    .map((segment) => {
      const match = /^\[(?:\.\.\.)?([^\]]+)\]$/.exec(segment);
      if (!match) return segment;
      used.add(match[1]);
      const value = params?.[match[1]];
      const parts = Array.isArray(value) ? value.map(paramText) : [paramText(value)];
      return parts.filter((part): part is string => part !== null).map(encodeURIComponent).join('/');
    });
  const query = Object.entries(params ?? {})
    .filter(([key]) => !used.has(key) && !key.startsWith('__'))
    .flatMap(([key, value]) => {
      const text = paramText(value);
      return text === null ? [] : [`${encodeURIComponent(key)}=${encodeURIComponent(text)}`];
    })
    .join('&');
  const path = `/${segments.filter((segment) => segment.length > 0).join('/')}`;
  return query ? `${path}?${query}` : path;
}
