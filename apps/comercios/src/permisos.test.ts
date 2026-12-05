import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { openDb } from "./db.js";
import { handlePublicMcp } from "./ias.js";
import { CONDITIONS_VERSION, confirmationEmail, emailOnDomain, newPermiso, optInBlock, permisoPage, transition, withAppUtm } from "./permisos.js";
import { type PriceRow, searchTerms } from "./precios.js";
import { importPrices, migrate, pgStore, sqliteStore, type Queryable } from "./store.js";

const row = (domain: string, title: string, price: number): PriceRow => ({
  storeId: domain.split(".")[0]!, store: domain, domain, title, price, url: `https://${domain}/p/${price}`, readAt: "2026-12-01",
});
const rows = [row("uno.cl", "Velador madera", 49990), row("www.dos.cl", "Velador madera nativa", 39990), row("tres.cl", "Velador blanco", 29990)];
const fill = () => {
  const local = openDb(":memory:");
  local.replacePrices(rows.map((r) => ({ storeId: r.storeId, text: r.title.toLowerCase(), price: r.price, data: r })));
  return local;
};

describe("a store's permission", () => {
  it("knows whether the email is on the store's domain", () => {
    expect(emailOnDomain("ventas@mitienda.cl", "www.mitienda.cl")).toBe(true);
    expect(emailOnDomain("a@tienda.mitienda.cl", "mitienda.cl")).toBe(true);
    expect(emailOnDomain("dueño@gmail.com", "mitienda.cl")).toBe(false);
    expect(emailOnDomain("x@otramitienda.cl", "mitienda.cl")).toBe(false);
  });

  it("starts pending, is confirmed once, and can be withdrawn but not confirmed again", () => {
    const p = newPermiso("www.MiTienda.cl", "ventas@mitienda.cl", "abcdef0123456789", new Date("2026-12-05T12:00:00Z"));
    expect(p).toMatchObject({ domain: "mitienda.cl", status: "pendiente", sameDomain: true, conditions: CONDITIONS_VERSION });
    expect(p.token).toMatch(/^[a-f0-9]{32}$/);
    const ok = transition(p, "confirmar")!;
    expect(ok.status).toBe("confirmado");
    expect(transition(ok, "confirmar")).toBeUndefined();
    const out = transition(ok, "retirar")!;
    expect(out.status).toBe("retirado");
    expect(transition(out, "confirmar")).toBeUndefined();
    expect(transition(out, "retirar")).toBeUndefined();
  });

  it("drafts the email with the link, and the pages offer the right button", () => {
    const p = newPermiso("mitienda.cl", "ventas@mitienda.cl", undefined);
    const mail = confirmationEmail(p, "https://panel.agentpey.com");
    expect(mail.to).toBe("ventas@mitienda.cl");
    expect(mail.body).toContain(`https://panel.agentpey.com/permiso/${p.token}`);
    expect(permisoPage(p)).toContain(`/permiso/${p.token}/confirmar`);
    expect(permisoPage(transition(p, "confirmar")!)).toContain(`/permiso/${p.token}/retirar`);
    expect(permisoPage(transition(p, "retirar")!)).not.toContain("<form");
    expect(optInBlock("abcdef0123456789", "a<b>.cl")).toContain("a&lt;b&gt;.cl");
  });

  it("adds the app's UTM to the store's own link", () => {
    expect(withAppUtm("https://uno.cl/p/1?color=rojo")).toBe("https://uno.cl/p/1?color=rojo&utm_source=chatgpt_app&utm_medium=referral&utm_campaign=agentpey_app");
    expect(withAppUtm("no es url")).toBe("no es url");
  });
});

describe("searching only authorized stores", () => {
  it("filters by domain, www or not, the same in SQLite and Postgres; none authorized finds nothing", async () => {
    const local = fill();
    const lite = sqliteStore(local);
    const terms = searchTerms("velador");
    expect((await lite.searchPrices(terms, 40)).rows).toHaveLength(3);
    expect((await lite.searchPrices(terms, 40, ["dos.cl", "uno.cl"])).rows.map((r) => r.domain)).toEqual(["www.dos.cl", "uno.cl"]);
    expect(await lite.searchPrices(terms, 40, [])).toEqual({ total: 0, rows: [] });

    const pglite = new PGlite();
    const q = pglite as unknown as Queryable;
    await migrate(q);
    await importPrices(q, local);
    const pg = pgStore(q);
    const found = await pg.searchPrices(terms, 1, ["dos.cl", "uno.cl"]);
    expect(found.rows.map((r) => r.domain)).toEqual(["www.dos.cl"]);
    expect(found.total).toBe(2);
    expect(await pg.searchPrices(terms, 40, [])).toEqual({ total: 0, rows: [] });

    // Permissions: only confirmed ones count, and a withdrawal removes the store.
    const a = newPermiso("uno.cl", "a@uno.cl", undefined);
    const b = newPermiso("www.dos.cl", "b@gmail.com", undefined);
    await pg.savePermiso(a);
    await pg.savePermiso(b);
    expect(await pg.authorizedDomains()).toEqual([]);
    await pg.savePermiso(transition(a, "confirmar")!);
    await pg.savePermiso(transition(b, "confirmar")!);
    expect(await pg.authorizedDomains()).toEqual(["dos.cl", "uno.cl"]);
    await pg.savePermiso(transition(transition(b, "confirmar")!, "retirar")!);
    expect(await pg.authorizedDomains()).toEqual(["uno.cl"]);
    expect((await pg.permiso(a.token))?.status).toBe("confirmado");
    expect(await pg.permisos()).toHaveLength(2);
    await pglite.close();
  }, 30_000);
});

describe("the ChatGPT app's MCP server", () => {
  const deps = { app: true, search: async () => ({ total: 1, rows: [rows[0]!] }), policies: async () => [] };

  it("has its own name and one search tool, no policies, no ads, and no link to the open web search", async () => {
    const init = (await handlePublicMcp(deps, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })) as { result: { serverInfo: { name: string }; instructions: string } };
    expect(init.result.serverInfo.name).toBe("agentpey-tiendas-chile");
    expect(init.result.instructions).toContain("Nadie paga por aparecer");
    const list = (await handlePublicMcp(deps, { jsonrpc: "2.0", id: 2, method: "tools/list" })) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(["buscar_precios"]);
    expect(list.result.tools[0]!.annotations.readOnlyHint).toBe(true);
    const pol = (await handlePublicMcp(deps, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "politicas_tienda", arguments: { tienda: "uno.cl" } } })) as { error?: unknown };
    expect(pol.error).toBeDefined();
    const r = (await handlePublicMcp(deps, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "buscar_precios", arguments: { consulta: "velador" } } })) as { result: { content: { text: string }[] } };
    expect(r.result.content[0]!.text).toContain("https://uno.cl/p/49990");
    expect(r.result.content[0]!.text).not.toContain("agentpey.com/chile/buscar");
  });
});
