import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cpuTimer } from "@/test/cpu-timer";
import { GuardError } from "./net-guard";
import { fetchPage, htmlToText } from "./web-fetch";

describe("htmlToText", () => {
  it("extracts title, meta description and visible text", () => {
    const html = `<!doctype html><html><head><title> Acme &amp; Co </title>
      <meta property="og:description" content="OG text"><meta name="description" content="Meta &quot;desc&quot;">
      <style>p { color: red }</style></head>
      <body><!-- hidden --><script>alert("<p>x</p>")</script><h1>Hello&nbsp;world</h1>
      <p>a &lt; b &#39;q&#39; &#x41;&#66;</p>line<br>break<svg><text>no</text></svg><noscript>no</noscript>3 < 4</body></html>`;
    expect(htmlToText(html)).toEqual({
      title: "Acme & Co",
      description: 'Meta "desc"',
      text: "Hello world\na < b 'q' AB\nline\nbreak3 < 4",
    });
  });

  it("falls back to og:description and caps the text", () => {
    const result = htmlToText(`<meta property="og:description" content="OG"><p>${"x".repeat(7000)}</p>`);
    expect(result.description).toBe("OG");
    expect(result.text).toHaveLength(6000);
  });

  it("stays fast on hostile markup", () => {
    const took = cpuTimer();
    htmlToText("<title".repeat(100_000) + "<!--".repeat(100_000) + "<a<".repeat(100_000));
    expect(took()).toBeLessThan(1000);
  });
});

describe("fetchPage", () => {
  let server: Server;
  let port: number;
  const vet = async (host: string) => {
    if (host === "evil.test") throw new GuardError("address_not_allowed");
    return "127.0.0.1";
  };
  const get = (path: string, timeoutMs?: number) => fetchPage(`http://site.test${path}`, { vet, port, timeoutMs });

  beforeAll(async () => {
    server = createServer((req, res) => {
      const [, route, n] = (req.url ?? "").split("/");
      if (route === "page") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("<title>Żółw</title><p>Cześć</p>");
      } else if (route === "chain") {
        if (Number(n) < 3) res.writeHead(302, { Location: `/chain/${Number(n) + 1}` }).end();
        else res.writeHead(200, { "Content-Type": "text/html" }).end("<p>end</p>");
      } else if (route === "loop") {
        res.writeHead(301, { Location: `/loop/${Number(n) + 1}` }).end();
      } else if (route === "evil") {
        res.writeHead(307, { Location: "http://evil.test/page" }).end();
      } else if (route === "json") {
        res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
      } else if (route === "latin") {
        res.writeHead(200, { "Content-Type": "text/html; charset=ISO-8859-2" }).end(Buffer.from([0x3c, 0x70, 0x3e, 0xb1]));
      } else if (route === "missing") {
        res.writeHead(404).end();
      } else if (route === "big") {
        res.writeHead(200, { "Content-Type": "text/html" });
        for (let i = 0; i < 20; i++) res.write("x".repeat(64 * 1024));
        res.end();
      } // "hang": never answers
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it("refuses other schemes, credentials and ports before connecting", async () => {
    expect(await fetchPage("ftp://site.test/", { vet })).toEqual({ ok: false, error: "invalid_url" });
    expect(await fetchPage("http://user:pw@site.test/", { vet })).toEqual({ ok: false, error: "invalid_url" });
    expect(await fetchPage("http://site.test:8080/", { vet })).toEqual({ ok: false, error: "port_not_allowed" });
    expect(await fetchPage("not a url", { vet })).toEqual({ ok: false, error: "invalid_url" });
    expect(await fetchPage("http://evil.test/", { vet })).toEqual({ ok: false, error: "address_not_allowed" });
  });

  it("fetches and converts a page", async () => {
    expect(await get("/page")).toEqual({ ok: true, page: { url: "http://site.test/page", title: "Żółw", description: "", text: "Cześć" } });
  });

  it("decodes the declared charset", async () => {
    expect(await get("/latin")).toMatchObject({ ok: true, page: { text: "ą" } });
  });

  it("follows up to three redirects and re-vets every hop", async () => {
    expect(await get("/chain/0")).toMatchObject({ ok: true, page: { url: "http://site.test/chain/3", text: "end" } });
    expect(await get("/loop/0")).toEqual({ ok: false, error: "too_many_redirects" });
    expect(await get("/evil")).toEqual({ ok: false, error: "address_not_allowed" });
  });

  it("rejects error statuses, non-HTML and oversized bodies", async () => {
    expect(await get("/missing")).toEqual({ ok: false, error: "http_error" });
    expect(await get("/json")).toEqual({ ok: false, error: "not_html" });
    expect(await get("/big")).toEqual({ ok: false, error: "too_large" });
  });

  it("times out on a server that never answers", async () => {
    expect(await get("/hang", 200)).toEqual({ ok: false, error: "timeout" });
  });
});
