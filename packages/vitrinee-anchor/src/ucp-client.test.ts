import { describe, expect, it } from "vitest";

import { assertFetchableUrl } from "./ucp-client.js";

describe("REVISION-29DIC VIT-13: assertFetchableUrl", () => {
  it("accepts https and loopback http", () => {
    expect(() => assertFetchableUrl("https://tienda.vitrinee.agentpey.com/.well-known/ucp")).not.toThrow();
    expect(() => assertFetchableUrl("http://127.0.0.1:4021/.well-known/ucp")).not.toThrow();
    expect(() => assertFetchableUrl("http://localhost:4021")).not.toThrow();
  });

  it("refuses plain http to the outside, and private or metadata addresses", () => {
    for (const url of ["http://tienda.example.com", "https://169.254.169.254/latest/meta-data", "https://10.0.0.5/", "https://192.168.1.1/", "https://172.20.0.1/", "ftp://x.example.com", "not a url"]) {
      expect(() => assertFetchableUrl(url), url).toThrow(expect.objectContaining({ code: "ValidationError" }));
    }
  });
});
