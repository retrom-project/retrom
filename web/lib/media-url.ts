export function coverThumbUrl(url: string): string {
  return url.includes("?") ? `${url}&variant=thumb` : `${url}?variant=thumb`;
}
