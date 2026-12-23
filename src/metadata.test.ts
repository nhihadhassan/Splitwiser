import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("private application metadata", () => {
  it("uses a generic canonical and strict indexing directives", async () => {
    const index = await readFile(new URL("../index.html", import.meta.url), "utf8");
    expect(index).toContain('<link rel="canonical" href="https://fairshare.nhihadhassan.ca/"');
    expect(index).toContain('content="noindex, nofollow, noarchive, nosnippet"');
    expect(index).toContain('property="og:type" content="website"');
    expect(index).toContain('name="twitter:card" content="summary_large_image"');
    expect(index).toContain('content="https://fairshare.nhihadhassan.ca/social-share.png"');
  });

  it("keeps robots conservative and publishes no sitemap", async () => {
    const robots = await readFile(new URL("../public/robots.txt", import.meta.url), "utf8");
    expect(robots).toContain("Allow: /$");
    expect(robots).toContain("Disallow: /");
    expect(robots).not.toMatch(/sitemap/i);
  });

  it("sends the baseline security headers on every route", async () => {
    const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8")) as {
      headers: { source: string; headers: { key: string; value: string }[] }[];
    };
    const rule = config.headers.find((item) => item.source === "/(.*)");
    const headers = Object.fromEntries((rule?.headers ?? []).map(({ key, value }) => [key, value]));
    expect(headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["Permissions-Policy"]).toContain("camera=()");
  });
});
