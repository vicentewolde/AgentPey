import { describe, expect, it } from "vitest";

import { cleanOverviewText, googleAiEngine, NoAiAnswer, readOverview } from "./google-ia.js";

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const OVERVIEW = {
  text_blocks: [
    { type: "paragraph", snippet: "Puedes comprar rascadores grandes en Felinus o Petco." },
    { type: "list", list: [{ title: "Felinus:", snippet: "torres de 130 cm.", snippet_links: [{ link: "https://felinus.cl/x" }] }] },
    { type: "expandable", text_blocks: [{ snippet: "Despacho a todo Chile." }] },
  ],
  references: [{ title: "Rascadores - Petco", link: "https://www.petco.cl/rascadores", source: "Petco" }],
};

describe("Google's AI answer through SerpApi", () => {
  it("reads every text block, nested ones too, and the cited links", () => {
    const a = readOverview(OVERVIEW)!;
    expect(a.text).toContain("Felinus o Petco");
    expect(a.text).toContain("Despacho a todo Chile");
    expect(a.urls).toEqual(["https://felinus.cl/x", "https://www.petco.cl/rascadores"]);
    expect(readOverview(undefined)).toBeUndefined();
    expect(readOverview({ page_token: "x" })).toBeUndefined();
  });

  it("follows a page_token at once, searches google.cl in Spanish and checks the quota first", async () => {
    const asked: string[] = [];
    const engine = googleAiEngine("k", async (url) => {
      asked.push(url);
      if (url.includes("account.json")) return ok({ total_searches_left: 10 });
      if (url.includes("engine=google_ai_overview")) return ok({ ai_overview: OVERVIEW });
      return ok({ ai_overview: { page_token: "tok" } });
    });
    const a = await engine.ask("¿dónde compro un rascador grande?");
    expect(a.urls).toContain("https://felinus.cl/x");
    expect(asked).toHaveLength(3);
    expect(asked[1]).toContain("google_domain=google.cl");
    expect(asked[1]).toContain("gl=cl");
    expect(asked[1]).toContain("hl=es");
    expect(asked[2]).toContain("page_token=tok");
  });

  it("says when Google shows no AI answer, and stops before running out of searches", async () => {
    const none = googleAiEngine("k", async (url) => (url.includes("account.json") ? ok({ total_searches_left: 5 }) : ok({ organic_results: [] })));
    await expect(none.ask("x")).rejects.toBeInstanceOf(NoAiAnswer);
    const asked: string[] = [];
    const empty = googleAiEngine("k", async (url) => {
      asked.push(url);
      return ok({ total_searches_left: 1 });
    });
    await expect(empty.ask("x")).rejects.toThrow("no quedan búsquedas");
    expect(asked).toHaveLength(1);
  });
});

describe("Google's screen-reader markers", () => {
  it("drops them and the space they leave", () => {
    expect(cleanOverviewText("Puedes comprar las Bolsas (90 bolsas)Ir al cuadro de diálogo del panel de producto de este artículo. en Chile en [Inicio del resaltado] Club de Perros y Gatos [Fin del resaltado] .")).toBe("Puedes comprar las Bolsas (90 bolsas) en Chile en Club de Perros y Gatos.");
    expect(cleanOverviewText("[Inicio del resaltado] SuperZoo [Fin del resaltado] , Petvet")).toBe("SuperZoo, Petvet");
    expect(readOverview({ text_blocks: [{ type: "paragraph", snippet: "[Inicio del resaltado]" }, { type: "paragraph", snippet: "En [Inicio del resaltado] B-Pets [Fin del resaltado] ." }] })?.text).toBe("En B-Pets.");
  });
});
