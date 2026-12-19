// Keep these classifiers aligned with backend/src/content.rs. Accept only stable
// same-origin asset routes, never arbitrary relative paths, URL credentials or schemes.
const ASSET = /^\/api\/v1\/assets\/[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOCAL_SUFFIX = /\.(?:localhost|local|internal|test|invalid|example|onion|lan|home|arpa|intranet|corp)$/;
export function markdownImageUrl(value: string, external = false, origin?: string): string | null {
 const raw = value.trim();
 if (ASSET.test(raw)) return raw.toLowerCase();
 if (new TextEncoder().encode(raw).length > 2048 || /[\u0000-\u0020\u007f\\]/.test(raw) || !/^https?:\/\/[^/?#]+/i.test(raw)) return null;
 // WHATWG removes/normalizes some syntax before parsing. Reject ambiguous authorities up front.
 const authority = raw.match(/^https?:\/\/([^/?#]+)/i)?.[1];
 if (!authority || /[@%]/.test(authority)) return null;
 try {
  const url = new URL(raw);
  if (origin && url.origin === origin && !url.search && !url.hash && ASSET.test(url.pathname)) return url.pathname.toLowerCase();
  if (!external || raw.includes('#') || url.href.length>2048 || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null;
  const labels = url.hostname.split('.');
  if (labels.length < 2 || labels.some(label => !DNS_LABEL.test(label)) ||
    !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1) ?? '') || LOCAL_SUFFIX.test(url.hostname)) return null;
  const path = decodeURIComponent(url.pathname);
  if (/[\u0000-\u001f\u007f\\]/.test(path) || /\.svgz?(?:[/?;]|$)/i.test(path)) return null;
  return url.href;
 } catch { return null; }
}
export const BLOCKED_MARKDOWN_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
