import { describe, expect, it } from "vitest";

import { STUDY_SLUG, studyHtml } from "./estudio.js";
import { sitemapXml } from "./guia.js";

describe("AI study page", () => {
  it("is a complete page with its canonical address and method", () => {
    const html = studyHtml();
    expect(html).toContain(`<link rel="canonical" href="https://agentpey.com/chile/${STUDY_SLUG}">`);
    expect(html).toContain('id="metodologia"');
    expect(html).toContain("1.929");
  });

  it("is listed in the sitemap when passed as a page", () => {
    expect(sitemapXml([], [], [], [{ slug: STUDY_SLUG, updatedAt: "2026-12-13" }])).toContain(`<loc>https://agentpey.com/chile/${STUDY_SLUG}</loc><lastmod>2026-12-13</lastmod>`);
  });
});
