/** Builds a Pinterest-shaped board RSS document for tests. */
export interface MockPin {
  id: string;
  title?: string;
  /** Thumbnail path segment size, e.g. "236x". */
  size?: string;
  /** Override the image host (for unapproved-host tests). */
  imageHost?: string;
  /** Omit the image entirely. */
  noImage?: boolean;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildFeedXml(pins: MockPin[], boardName = "Test Board"): string {
  const items = pins
    .map((pin) => {
      const link = `https://www.pinterest.com/pin/${pin.id}/`;
      const size = pin.size ?? "236x";
      const host = pin.imageHost ?? "i.pinimg.com";
      const img = pin.noImage
        ? ""
        : `<img src="https://${host}/${size}/aa/bb/cc/${pin.id}.jpg">`;
      const description = `<a href="${link}">${img}</a>${escapeXml(pin.title ?? "pin title")}`;
      return [
        "        <item>",
        `            <title>${escapeXml(pin.title ?? `Title ${pin.id}`)}</title>`,
        `            <link>${link}</link>`,
        `            <description>${escapeXml(description)}</description>`,
        `            <pubDate>Thu, 09 Nov 2017 23:13:20 GMT</pubDate>`,
        `            <guid>${link}</guid>`,
        "        </item>",
      ].join("\n");
    })
    .join("\n");

  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
    <channel>
        <title>${escapeXml(boardName)}</title>
        <link>https://www.pinterest.com/user/board</link>
        <description>board description</description>
${items}
    </channel>
</rss>`;
}

export function xmlResponse(body: string, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/rss+xml; charset=utf-8");
  return new Response(body, { ...init, headers });
}
