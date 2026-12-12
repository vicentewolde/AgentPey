import { describe, expect, it } from "vitest";

import { answerSources, sourceKind, sourceMap } from "./fuentes.js";
import { sourcesBlock } from "./panel-rapido.js";

describe("the source map", () => {
  it.each([
    ["articulo.mercadolibre.cl", "marketplace"], ["www.falabella.com", "marketplace"], ["solotodo.cl", "comparador"],
    ["superprof.cl", "resenas"], ["maps.google.com", "resenas"], ["reclamos.cl", "resenas"],
    ["www.latercera.com", "medio"], ["blog.tiendax.cl", "medio"], ["es.wikipedia.org", "medio"],
    ["youtube.com", "redes"], ["m.facebook.com", "redes"], ["petco.cl", "tienda"], ["boxer.cl", "tienda"],
  ])("knows %s is %s", (host, kind) => expect(sourceKind(host)).toBe(kind));

  it("keeps an answer's cited sites, without the store, search engines, the assistants or repeats", () => {
    expect(answerSources("felinus.cl", [
      "https://felinus.cl/p/1", "https://tienda.felinus.cl/x", "https://www.google.com/search?q=x", "https://maps.google.com/?cid=1",
      "https://chatgpt.com/x", "https://petco.cl/a", "https://www.petco.cl/b", "no es url",
    ])).toEqual(["maps.google.com", "petco.cl"]);
  });

  it("groups by kind, counts each site once per answer and orders where a small store can act first", () => {
    const groups = sourceMap([["petco.cl", "superprof.cl", "petco.cl"], ["petco.cl", "latercera.com"], ["youtube.com"]]);
    expect(groups.map((g) => g.kind)).toEqual(["resenas", "medio", "redes", "tienda"]);
    expect(groups.at(-1)!.hosts).toEqual([{ domain: "petco.cl", count: 2 }]);
    expect(groups.every((g) => g.action.length > 0)).toBe(true);
    expect(groups.map((g) => g.action).join(" ")).not.toMatch(/compra(r)? (links|enlaces|menciones)/i);
    expect(sourceMap([])).toEqual([]);
  });

  it("renders each group with its step, escaping the domains", () => {
    const html = sourcesBlock(sourceMap([["a<b>.cl", "superprof.cl"]]));
    expect(html).toContain("Dónde buscó la IA en tu lugar");
    expect(html).toContain("Reseñas y directorios");
    expect(html).toContain("a&lt;b&gt;.cl");
  });
});
