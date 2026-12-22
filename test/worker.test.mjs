import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

function makeRequest(path, { headers = {}, cf = {}, method = "GET" } = {}) {
  const req = new Request(`https://ip.example.com${path}`, {
    method,
    headers,
  });
  Object.defineProperty(req, "cf", {
    value: cf,
    configurable: true,
  });
  return req;
}

const SAMPLE_CF = {
  country: "JP",
  region: "Tokyo",
  regionCode: "13",
  city: "Tokyo",
  postalCode: "100-0001",
  continent: "AS",
  timezone: "Asia/Tokyo",
  latitude: "35.6895",
  longitude: "139.6917",
  isEUCountry: "0",
  asn: 13335,
  asOrganization: "Cloudflare, Inc.",
  colo: "NRT",
  httpProtocol: "HTTP/3",
  tlsVersion: "TLSv1.3",
  tlsCipher: "AEAD-AES128-GCM-SHA256",
  clientTcpRtt: 4,
};

test("returns dark sharp-cornered HTML for browser User-Agent", async () => {
  const req = makeRequest("/", {
    headers: {
      "cf-connecting-ip": "203.0.113.42",
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "cf-ray": "8a1b2c3d4e5f-NRT",
    },
    cf: SAMPLE_CF,
  });

  const res = await worker.fetch(req);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");

  const html = await res.text();
  assert.match(html, /border-radius:\s*0\s*!important/);
  assert.match(html, /203\.0\.113\.42/);
  assert.match(html, /AS13335/);
  assert.match(html, /NRT/);
  assert.match(html, /Cloudflare, Inc\./);
  assert.match(html, /Asia\/Tokyo/);
  assert.match(html, /35\.6895, 139\.6917/);
});

test("returns JSON automatically for curl User-Agent on /", async () => {
  const req = makeRequest("/", {
    headers: {
      "cf-connecting-ip": "2001:db8::1",
      "user-agent": "curl/8.7.1",
      accept: "*/*",
    },
    cf: SAMPLE_CF,
  });

  const res = await worker.fetch(req);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /application\/json/);

  const body = await res.text();
  assert.ok(body.endsWith("\n"));
  const data = JSON.parse(body);

  assert.equal(data.ip, "2001:db8::1");
  assert.equal(data.ipVersion, "IPv6");
  assert.equal(data.source, "cloudflare-worker");
  assert.equal(data.location.country, "JP");
  assert.equal(data.location.isEUCountry, false);
  assert.equal(data.location.latitude, 35.6895);
  assert.equal(data.network.asn, 13335);
  assert.equal(data.network.colo, "NRT");
});

test("returns JSON when Accept prefers application/json", async () => {
  const req = makeRequest("/", {
    headers: {
      "x-forwarded-for": "198.51.100.10, 10.0.0.1",
      "user-agent": "CustomBrowser/1.0",
      accept: "application/json, text/html;q=0.5",
    },
    cf: SAMPLE_CF,
  });

  const res = await worker.fetch(req);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /application\/json/);

  const data = await res.json();
  assert.equal(data.ip, "198.51.100.10");
  assert.equal(data.ipVersion, "IPv4");
});

test("explicit /json, /ip, /raw, and /health endpoints work", async () => {
  const jsonRes = await worker.fetch(
    makeRequest("/json?pretty=0", {
      headers: { "cf-connecting-ip": "192.0.2.9" },
      cf: SAMPLE_CF,
    }),
  );
  assert.equal(jsonRes.status, 200);
  assert.match(jsonRes.headers.get("content-type"), /application\/json/);
  const compact = await jsonRes.text();
  assert.equal(compact.trim().includes("\n"), false);

  const ipRes = await worker.fetch(
    makeRequest("/ip", {
      headers: { "cf-connecting-ip": "192.0.2.9" },
    }),
  );
  assert.equal(ipRes.status, 200);
  assert.match(ipRes.headers.get("content-type"), /text\/plain/);
  assert.equal(await ipRes.text(), "192.0.2.9\n");

  const rawRes = await worker.fetch(
    makeRequest("/raw", {
      headers: {
        "cf-connecting-ip": "192.0.2.9",
        cookie: "secret=should-not-leak",
        authorization: "Bearer should-not-leak",
        "user-agent": "curl/8.7.1",
      },
      cf: SAMPLE_CF,
    }),
  );
  assert.equal(rawRes.status, 200);
  const rawData = await rawRes.json();
  assert.equal(rawData.cf.colo, "NRT");
  assert.equal(rawData.headers.cookie, undefined);
  assert.equal(rawData.headers.authorization, undefined);

  const healthRes = await worker.fetch(makeRequest("/health"));
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.status, "ok");
});

test("escapes untrusted header values in HTML output", async () => {
  const req = makeRequest("/", {
    headers: {
      "cf-connecting-ip": "203.0.113.1",
      "user-agent": "<script>alert(1)</script>",
      accept: "text/html",
    },
    cf: {},
  });

  const res = await worker.fetch(req);
  const html = await res.text();
  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /\\u003cscript\\u003e/);
});

test("handles OPTIONS, 405, and 404 properly", async () => {
  const optRes = await worker.fetch(makeRequest("/", { method: "OPTIONS" }));
  assert.equal(optRes.status, 204);

  const postRes = await worker.fetch(makeRequest("/", { method: "POST" }));
  assert.equal(postRes.status, 405);

  const notFoundRes = await worker.fetch(makeRequest("/unknown-path"));
  assert.equal(notFoundRes.status, 404);
});
