/**
 * IP Query Worker
 * Pure Cloudflare Worker data (request.cf + safe request headers).
 * Zero external API calls, zero storage, sharp dark minimalist UI.
 */

const CLI_UA_PATTERN =
  /\b(curl|wget|httpie|aria2|fetch|libcurl|go-http-client|python-requests|python-urllib|aiohttp|httpx|undici|axios|okhttp|powershell|windows-powershell|insomnia|postman|xh|http-client)\b/i;

const SAFE_RAW_HEADERS = [
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "x-real-ip",
  "x-forwarded-for",
  "x-forwarded-proto",
  "host",
  "user-agent",
  "accept",
  "accept-language",
  "accept-encoding",
  "referer",
  "origin",
  "sec-ch-ua",
  "sec-ch-ua-platform",
  "sec-ch-ua-mobile",
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Accept, Content-Type",
};

function firstNonEmpty(...values) {
  for (const val of values) {
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      return String(val).trim();
    }
  }
  return null;
}

function getClientIp(headers) {
  const cfIp = firstNonEmpty(headers.get("cf-connecting-ip"));
  if (cfIp) return cfIp;

  const realIp = firstNonEmpty(headers.get("x-real-ip"));
  if (realIp) return realIp;

  const forwarded = firstNonEmpty(headers.get("x-forwarded-for"));
  if (forwarded) {
    const first = forwarded.split(",")[0].trim();
    if (first) return first;
  }

  return "unknown";
}

function detectIpVersion(ip) {
  if (!ip || ip === "unknown") return null;
  return ip.includes(":") ? "IPv6" : "IPv4";
}

function pickSafeHeaders(headers) {
  const result = {};
  for (const name of SAFE_RAW_HEADERS) {
    const value = headers.get(name);
    if (value !== null && value !== "") {
      result[name] = value;
    }
  }
  return result;
}

function parseCoordinate(value) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function buildPayload(request, url) {
  const headers = request.headers;
  const cf = request.cf && typeof request.cf === "object" ? request.cf : {};
  const ip = getClientIp(headers);
  const ipVersion = detectIpVersion(ip);
  const latitude = parseCoordinate(cf.latitude);
  const longitude = parseCoordinate(cf.longitude);

  const asn =
    cf.asn !== undefined && cf.asn !== null && cf.asn !== ""
      ? Number(cf.asn)
      : null;

  const payload = {
    ip,
    ipVersion,
    timestamp: new Date().toISOString(),
    source: "cloudflare-worker",
    location: {
      country: firstNonEmpty(cf.country, headers.get("cf-ipcountry")),
      region: firstNonEmpty(cf.region),
      regionCode: firstNonEmpty(cf.regionCode),
      city: firstNonEmpty(cf.city),
      postalCode: firstNonEmpty(cf.postalCode),
      continent: firstNonEmpty(cf.continent),
      metroCode: firstNonEmpty(cf.metroCode),
      timezone: firstNonEmpty(cf.timezone),
      latitude,
      longitude,
      isEUCountry: cf.isEUCountry === "1" ? true : cf.isEUCountry === "0" ? false : null,
    },
    network: {
      asn: Number.isFinite(asn) ? asn : null,
      asOrganization: firstNonEmpty(cf.asOrganization),
      colo: firstNonEmpty(cf.colo),
      httpProtocol: firstNonEmpty(cf.httpProtocol),
      tlsVersion: firstNonEmpty(cf.tlsVersion),
      tlsCipher: firstNonEmpty(cf.tlsCipher),
      clientTcpRtt:
        typeof cf.clientTcpRtt === "number" ? cf.clientTcpRtt : null,
    },
    client: {
      userAgent: firstNonEmpty(headers.get("user-agent")),
      acceptLanguage: firstNonEmpty(headers.get("accept-language")),
      host: firstNonEmpty(headers.get("host"), url.host),
      method: request.method,
      cfRay: firstNonEmpty(headers.get("cf-ray")),
      referer: firstNonEmpty(headers.get("referer")),
    },
  };

  return { payload, rawCf: cf, safeHeaders: pickSafeHeaders(headers) };
}

function acceptsJsonOverHtml(request) {
  const accept = (request.headers.get("accept") || "").toLowerCase();
  if (!accept) return false;

  const jsonIdx = accept.indexOf("application/json");
  if (jsonIdx === -1) return false;

  const htmlIdx = accept.indexOf("text/html");
  if (htmlIdx === -1) return true;

  return jsonIdx < htmlIdx;
}

function isCliClient(request) {
  const ua = request.headers.get("user-agent") || "";
  return CLI_UA_PATTERN.test(ua);
}

function resolveMode(request, url) {
  const format = (url.searchParams.get("format") || "").toLowerCase();
  if (format === "json") return "json";
  if (format === "raw") return "raw";
  if (format === "text" || format === "ip") return "text";
  if (format === "html") return "html";

  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/json" || path === "/api" || path === "/api/ip") {
    return "json";
  }
  if (path === "/raw") {
    return "raw";
  }
  if (path === "/ip" || path === "/text") {
    return "text";
  }
  if (path === "/health") {
    return "health";
  }
  if (path === "/") {
    if (acceptsJsonOverHtml(request) || isCliClient(request)) {
      return "json";
    }
    return "html";
  }

  return "not_found";
}

function jsonResponse(data, status = 200, pretty = true) {
  const body = pretty
    ? `${JSON.stringify(data, null, 2)}\n`
    : `${JSON.stringify(data)}\n`;
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Vary: "Accept, User-Agent",
      "X-Content-Type-Options": "nosniff",
      ...CORS_HEADERS,
    },
  });
}

function textResponse(text, status = 200) {
  return new Response(`${text}\n`, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Vary: "Accept, User-Agent",
      "X-Content-Type-Options": "nosniff",
      ...CORS_HEADERS,
    },
  });
}

function escapeHtml(value) {
  if (value === null || value === undefined) return "—";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(data) {
  return JSON.stringify(data, null, 2)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function renderRow(label, value, mono = true) {
  const display =
    value === null || value === undefined || value === "" ? "—" : String(value);
  const mutedClass = display === "—" ? " is-empty" : "";
  const valClass = mono ? "kv-val mono" : "kv-val";
  return `<div class="kv-row"><dt class="kv-key">${escapeHtml(label)}</dt><dd class="${valClass}${mutedClass}">${escapeHtml(display)}</dd></div>`;
}

function renderHtml(payload, rawCf, url) {
  const origin = `${url.protocol}//${url.host}`;
  const coords =
    payload.location.latitude !== null && payload.location.longitude !== null
      ? `${payload.location.latitude.toFixed(4)}, ${payload.location.longitude.toFixed(4)}`
      : null;

  const asnText =
    payload.network.asn !== null ? `AS${payload.network.asn}` : null;

  const rttText =
    payload.network.clientTcpRtt !== null
      ? `${payload.network.clientTcpRtt} ms`
      : null;

  const euText =
    payload.location.isEUCountry === null
      ? null
      : payload.location.isEUCountry
        ? "YES"
        : "NO";

  const jsonPretty = JSON.stringify(payload, null, 2);
  const jsonForScript = safeJsonForScript({
    ...payload,
    raw: rawCf,
  });

  const tags = [
    payload.ipVersion,
    payload.location.country,
    payload.network.colo,
  ].filter(Boolean);

  const curlCommands = [
    {
      label: "AUTO JSON",
      cmd: `curl ${origin}`,
      note: "Detects CLI User-Agent",
    },
    {
      label: "EXPLICIT JSON",
      cmd: `curl ${origin}/json`,
      note: "Always returns JSON",
    },
    {
      label: "ACCEPT HEADER",
      cmd: `curl -H "Accept: application/json" ${origin}`,
      note: "Content negotiation",
    },
    {
      label: "PLAIN IP",
      cmd: `curl ${origin}/ip`,
      note: "IP string only",
    },
    {
      label: "RAW CF DATA",
      cmd: `curl ${origin}/raw`,
      note: "Full request.cf + headers",
    },
  ];

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>IP // ${escapeHtml(payload.ip)}</title>
  <meta name="description" content="Pure Cloudflare Worker IP query tool with zero external APIs and automatic curl JSON support.">
  <style>
    :root {
      --bg: #080808;
      --surface: #0e0e0e;
      --surface-hover: #151515;
      --border: #242424;
      --border-strong: #404040;
      --text: #f5f5f5;
      --text-secondary: #a3a3a3;
      --text-muted: #666666;
      --accent: #f5f5f5;
      --accent-ink: #080808;
      --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Noto Sans SC", sans-serif;
      --font-mono: "JetBrains Mono", "IBM Plex Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    *, *::before, *::after {
      box-sizing: border-box;
      border-radius: 0 !important;
    }

    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background-color: var(--bg);
      color: var(--text);
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }

    body {
      display: flex;
      flex-direction: column;
      min-height: 100vh;
    }

    .mono {
      font-family: var(--font-mono);
    }

    .shell {
      width: 100%;
      max-width: 1120px;
      margin: 0 auto;
      padding: 0 20px;
      display: flex;
      flex-direction: column;
      flex: 1;
    }

    /* Top bar */
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 18px 0;
      border-bottom: 1px solid var(--border);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }

    .status-square {
      width: 8px;
      height: 8px;
      background: var(--text);
      flex-shrink: 0;
    }

    .brand-name {
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--text);
      white-space: nowrap;
    }

    .brand-sub {
      font-family: var(--font-mono);
      font-size: 11px;
      letter-spacing: 0.08em;
      color: var(--text-muted);
      border-left: 1px solid var(--border);
      padding-left: 12px;
      white-space: nowrap;
    }

    .tabs {
      display: flex;
      border: 1px solid var(--border);
      flex-shrink: 0;
    }

    .tab-btn {
      appearance: none;
      background: transparent;
      border: none;
      border-right: 1px solid var(--border);
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 11px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      padding: 7px 14px;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
    }

    .tab-btn:last-child {
      border-right: none;
    }

    .tab-btn:hover {
      background: var(--surface-hover);
      color: var(--text);
    }

    .tab-btn[aria-selected="true"] {
      background: var(--accent);
      color: var(--accent-ink);
      font-weight: 600;
    }

    /* Hero section */
    .hero {
      padding: 48px 0 40px;
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 24px;
    }

    .hero-label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
    }

    .section-eyebrow {
      font-family: var(--font-mono);
      font-size: 11px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin: 0;
    }

    .tag-row {
      display: flex;
      flex-wrap: wrap;
      gap: 0;
      border: 1px solid var(--border);
    }

    .tag {
      font-family: var(--font-mono);
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--text-secondary);
      padding: 4px 10px;
      border-right: 1px solid var(--border);
    }

    .tag:last-child {
      border-right: none;
    }

    .hero-main {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 24px;
      flex-wrap: wrap;
    }

    .ip-address {
      margin: 0;
      font-family: var(--font-mono);
      font-size: clamp(1.75rem, 5.2vw, 3.75rem);
      font-weight: 500;
      letter-spacing: -0.025em;
      line-height: 1.05;
      color: var(--text);
      word-break: break-all;
    }

    .hero-actions {
      display: flex;
      gap: 0;
      border: 1px solid var(--border-strong);
      flex-shrink: 0;
    }

    .btn {
      appearance: none;
      background: var(--surface);
      color: var(--text);
      border: none;
      border-right: 1px solid var(--border-strong);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      padding: 11px 18px;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease;
      white-space: nowrap;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .btn:last-child {
      border-right: none;
    }

    .btn:hover {
      background: var(--surface-hover);
    }

    .btn-primary {
      background: var(--accent);
      color: var(--accent-ink);
      font-weight: 600;
    }

    .btn-primary:hover {
      background: #e0e0e0;
    }

    .btn:focus-visible,
    .tab-btn:focus-visible,
    .copy-mini:focus-visible {
      outline: 1px solid var(--text);
      outline-offset: -2px;
    }

    /* Data Grid */
    .panel {
      display: block;
    }

    .panel[hidden] {
      display: none;
    }

    .spec-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      border-bottom: 1px solid var(--border);
    }

    .spec-col {
      padding: 28px 24px 24px 0;
      border-right: 1px solid var(--border);
      min-width: 0;
    }

    .spec-col + .spec-col {
      padding-left: 24px;
    }

    .spec-col:last-child {
      border-right: none;
      padding-right: 0;
    }

    .col-title {
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--text);
      margin: 0 0 18px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border);
    }

    .kv-list {
      margin: 0;
      display: flex;
      flex-direction: column;
    }

    .kv-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 16px;
      padding: 9px 0;
      border-bottom: 1px solid #161616;
    }

    .kv-row:last-child {
      border-bottom: none;
    }

    .kv-key {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-muted);
      letter-spacing: 0.04em;
      text-transform: uppercase;
      flex-shrink: 0;
    }

    .kv-val {
      margin: 0;
      font-size: 12.5px;
      color: var(--text);
      text-align: right;
      word-break: break-word;
      overflow-wrap: anywhere;
    }

    .kv-val.is-empty {
      color: var(--text-muted);
    }

    /* CLI section */
    .cli-section {
      padding: 32px 0 40px;
    }

    .cli-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 16px;
      gap: 12px;
      flex-wrap: wrap;
    }

    .cli-table {
      border: 1px solid var(--border);
      background: var(--surface);
    }

    .cli-row {
      display: grid;
      grid-template-columns: 140px minmax(0, 1fr) 180px auto;
      align-items: center;
      gap: 16px;
      padding: 12px 14px;
      border-bottom: 1px solid var(--border);
      transition: background-color 120ms ease;
    }

    .cli-row:last-child {
      border-bottom: none;
    }

    .cli-row:hover {
      background: var(--surface-hover);
    }

    .cli-label {
      font-family: var(--font-mono);
      font-size: 11px;
      letter-spacing: 0.08em;
      color: var(--text-secondary);
      text-transform: uppercase;
    }

    .cli-cmd {
      font-family: var(--font-mono);
      font-size: 12.5px;
      color: var(--text);
      overflow-x: auto;
      white-space: nowrap;
      user-select: all;
    }

    .cli-note {
      font-size: 12px;
      color: var(--text-muted);
      text-align: right;
    }

    .copy-mini {
      appearance: none;
      background: transparent;
      border: 1px solid var(--border-strong);
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 10px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      padding: 5px 10px;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
      min-width: 64px;
    }

    .copy-mini:hover {
      border-color: var(--text);
      color: var(--text);
    }

    .copy-mini.is-copied {
      background: var(--accent);
      border-color: var(--accent);
      color: var(--accent-ink);
      font-weight: 600;
    }

    /* Raw JSON Panel */
    .json-section {
      padding: 28px 0 40px;
    }

    .json-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 14px;
      border: 1px solid var(--border);
      border-bottom: none;
      background: var(--surface);
      flex-wrap: wrap;
    }

    .json-toggle-group {
      display: flex;
      gap: 0;
      border: 1px solid var(--border);
    }

    .json-toggle-group .tab-btn {
      padding: 5px 12px;
      font-size: 10.5px;
    }

    .json-actions {
      display: flex;
      gap: 8px;
    }

    .json-pre {
      margin: 0;
      padding: 20px;
      border: 1px solid var(--border);
      background: #0b0b0b;
      color: #e5e5e5;
      font-family: var(--font-mono);
      font-size: 12.5px;
      line-height: 1.65;
      overflow-x: auto;
      white-space: pre;
    }

    /* Footer */
    .footer {
      margin-top: auto;
      padding: 18px 0 24px;
      border-top: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      font-family: var(--font-mono);
      font-size: 11px;
      letter-spacing: 0.08em;
      color: var(--text-muted);
      text-transform: uppercase;
    }

    /* Toast */
    .toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      background: var(--accent);
      color: var(--accent-ink);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      padding: 10px 16px;
      border: 1px solid var(--accent);
      opacity: 0;
      transform: translateY(6px);
      pointer-events: none;
      transition: opacity 140ms ease, transform 140ms ease;
    }

    .toast.is-visible {
      opacity: 1;
      transform: translateY(0);
    }

    /* Responsive */
    @media (max-width: 900px) {
      .spec-grid {
        grid-template-columns: 1fr;
      }

      .spec-col {
        padding: 24px 0;
        border-right: none;
        border-bottom: 1px solid var(--border);
      }

      .spec-col + .spec-col {
        padding-left: 0;
      }

      .spec-col:last-child {
        border-bottom: none;
      }

      .cli-row {
        grid-template-columns: 1fr auto;
        gap: 8px 12px;
      }

      .cli-cmd {
        grid-column: 1 / -1;
        order: 3;
      }

      .cli-note {
        display: none;
      }
    }

    @media (max-width: 560px) {
      .shell {
        padding: 0 14px;
      }

      .brand-sub {
        display: none;
      }

      .hero {
        padding: 32px 0 28px;
      }

      .hero-actions {
        width: 100%;
      }

      .hero-actions .btn {
        flex: 1;
      }
    }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <span class="status-square" aria-hidden="true"></span>
        <span class="brand-name">IP // WORKER</span>
        <span class="brand-sub">CF EDGE ONLY</span>
      </div>
      <div class="tabs" role="tablist" aria-label="View mode">
        <button id="tab-overview" class="tab-btn" type="button" role="tab" aria-selected="true" aria-controls="panel-overview">OVERVIEW</button>
        <button id="tab-json" class="tab-btn" type="button" role="tab" aria-selected="false" aria-controls="panel-json">JSON</button>
      </div>
    </header>

    <main>
      <section class="hero" aria-label="Client IP address">
        <div class="hero-label-row">
          <p class="section-eyebrow">CLIENT IP ADDRESS</p>
          ${tags.length ? `<div class="tag-row">${tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</div>` : ""}
        </div>
        <div class="hero-main">
          <h1 id="ip-value" class="ip-address">${escapeHtml(payload.ip)}</h1>
          <div class="hero-actions">
            <button id="btn-copy-ip" class="btn btn-primary" type="button">COPY IP</button>
            <button id="btn-copy-json" class="btn" type="button">COPY JSON</button>
            <a id="link-open-json" class="btn" href="/json" target="_blank" rel="noopener">/JSON ↗</a>
          </div>
        </div>
      </section>

      <div id="panel-overview" class="panel" role="tabpanel" aria-labelledby="tab-overview">
        <section class="spec-grid" aria-label="Edge metadata">
          <div class="spec-col">
            <h2 class="col-title">LOCATION</h2>
            <dl class="kv-list">
              ${renderRow("Country", payload.location.country)}
              ${renderRow("Region", payload.location.region, false)}
              ${renderRow("Region Code", payload.location.regionCode)}
              ${renderRow("City", payload.location.city, false)}
              ${renderRow("Postal Code", payload.location.postalCode)}
              ${renderRow("Continent", payload.location.continent)}
              ${renderRow("Timezone", payload.location.timezone)}
              ${renderRow("Coordinates", coords)}
              ${renderRow("EU Country", euText)}
            </dl>
          </div>

          <div class="spec-col">
            <h2 class="col-title">NETWORK</h2>
            <dl class="kv-list">
              ${renderRow("ASN", asnText)}
              ${renderRow("Organization", payload.network.asOrganization, false)}
              ${renderRow("Edge Colo", payload.network.colo)}
              ${renderRow("Protocol", payload.network.httpProtocol)}
              ${renderRow("TLS Version", payload.network.tlsVersion)}
              ${renderRow("TLS Cipher", payload.network.tlsCipher)}
              ${renderRow("TCP RTT", rttText)}
            </dl>
          </div>

          <div class="spec-col">
            <h2 class="col-title">CLIENT</h2>
            <dl class="kv-list">
              ${renderRow("Host", payload.client.host)}
              ${renderRow("Method", payload.client.method)}
              ${renderRow("CF-Ray", payload.client.cfRay)}
              ${renderRow("Language", payload.client.acceptLanguage)}
              ${renderRow("User-Agent", payload.client.userAgent, false)}
              ${renderRow("Referer", payload.client.referer)}
            </dl>
          </div>
        </section>

        <section class="cli-section" aria-label="CLI curl examples">
          <div class="cli-header">
            <p class="section-eyebrow">CLI / CURL ENDPOINTS</p>
            <span class="section-eyebrow">AUTO-JSON FOR CURL &amp; HTTP CLIENTS</span>
          </div>
          <div class="cli-table">
            ${curlCommands
              .map(
                (item, idx) => `
              <div class="cli-row">
                <span class="cli-label">${escapeHtml(item.label)}</span>
                <code class="cli-cmd" id="cmd-${idx}">${escapeHtml(item.cmd)}</code>
                <span class="cli-note">${escapeHtml(item.note)}</span>
                <button class="copy-mini" type="button" data-copy-target="cmd-${idx}">COPY</button>
              </div>`,
              )
              .join("")}
          </div>
        </section>
      </div>

      <div id="panel-json" class="panel" role="tabpanel" aria-labelledby="tab-json" hidden>
        <section class="json-section">
          <div class="json-toolbar">
            <div class="json-toggle-group" role="tablist" aria-label="JSON payload view">
              <button id="json-mode-formatted" class="tab-btn" type="button" aria-selected="true">STRUCTURED</button>
              <button id="json-mode-raw" class="tab-btn" type="button" aria-selected="false">RAW CF</button>
            </div>
            <div class="json-actions">
              <button id="btn-copy-panel-json" class="copy-mini" type="button">COPY</button>
              <button id="btn-download-json" class="copy-mini" type="button">DOWNLOAD</button>
            </div>
          </div>
          <pre id="json-output" class="json-pre">${escapeHtml(jsonPretty)}</pre>
        </section>
      </div>
    </main>

    <footer class="footer">
      <span>PURE CLOUDFLARE WORKER · NO EXTERNAL API</span>
      <span id="footer-ts">${escapeHtml(payload.timestamp)}</span>
    </footer>
  </div>

  <div id="toast" class="toast" role="status" aria-live="polite"></div>

  <script id="ip-data" type="application/json">${jsonForScript}</script>
  <script>
    (function () {
      const rawText = document.getElementById("ip-data").textContent || "{}";
      const fullData = JSON.parse(rawText);
      const structuredData = Object.assign({}, fullData);
      delete structuredData.raw;

      let activeJsonMode = "structured";
      let toastTimer = null;

      const toast = document.getElementById("toast");
      const jsonOutput = document.getElementById("json-output");
      const tabOverview = document.getElementById("tab-overview");
      const tabJson = document.getElementById("tab-json");
      const panelOverview = document.getElementById("panel-overview");
      const panelJson = document.getElementById("panel-json");
      const btnModeFormatted = document.getElementById("json-mode-formatted");
      const btnModeRaw = document.getElementById("json-mode-raw");

      function showToast(message) {
        toast.textContent = message;
        toast.classList.add("is-visible");
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
          toast.classList.remove("is-visible");
        }, 1600);
      }

      async function copyText(text, label) {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
          }
          showToast(label || "COPIED");
          return true;
        } catch (err) {
          showToast("COPY FAILED");
          return false;
        }
      }

      function currentJsonText() {
        const obj = activeJsonMode === "raw" ? fullData.raw || {} : structuredData;
        return JSON.stringify(obj, null, 2);
      }

      function setView(view) {
        const isJson = view === "json";
        tabOverview.setAttribute("aria-selected", String(!isJson));
        tabJson.setAttribute("aria-selected", String(isJson));
        panelOverview.hidden = isJson;
        panelJson.hidden = !isJson;
      }

      function setJsonMode(mode) {
        activeJsonMode = mode;
        const isRaw = mode === "raw";
        btnModeFormatted.setAttribute("aria-selected", String(!isRaw));
        btnModeRaw.setAttribute("aria-selected", String(isRaw));
        jsonOutput.textContent = currentJsonText();
      }

      tabOverview.addEventListener("click", function () {
        setView("overview");
      });

      tabJson.addEventListener("click", function () {
        setView("json");
      });

      btnModeFormatted.addEventListener("click", function () {
        setJsonMode("structured");
      });

      btnModeRaw.addEventListener("click", function () {
        setJsonMode("raw");
      });

      document.getElementById("btn-copy-ip").addEventListener("click", function () {
        copyText(fullData.ip, "IP COPIED");
      });

      document.getElementById("btn-copy-json").addEventListener("click", function () {
        copyText(JSON.stringify(structuredData, null, 2), "JSON COPIED");
      });

      document.getElementById("btn-copy-panel-json").addEventListener("click", function (e) {
        const btn = e.currentTarget;
        copyText(currentJsonText(), "JSON COPIED").then(function (ok) {
          if (ok) {
            btn.classList.add("is-copied");
            btn.textContent = "DONE";
            setTimeout(function () {
              btn.classList.remove("is-copied");
              btn.textContent = "COPY";
            }, 1200);
          }
        });
      });

      document.getElementById("btn-download-json").addEventListener("click", function () {
        const blob = new Blob([currentJsonText() + "\\n"], { type: "application/json" });
        const href = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = href;
        a.download = activeJsonMode === "raw" ? "ip-raw-cf.json" : "ip-info.json";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(href);
        showToast("DOWNLOADED");
      });

      document.querySelectorAll("[data-copy-target]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const targetId = btn.getAttribute("data-copy-target");
          const el = document.getElementById(targetId);
          if (!el) return;
          copyText(el.textContent || "", "COMMAND COPIED").then(function (ok) {
            if (ok) {
              btn.classList.add("is-copied");
              btn.textContent = "DONE";
              setTimeout(function () {
                btn.classList.remove("is-copied");
                btn.textContent = "COPY";
              }, 1200);
            }
          });
        });
      });
    })();
  </script>
</body>
</html>`;
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ error: "Method Not Allowed" }, 405, true);
    }

    const url = new URL(request.url);
    const mode = resolveMode(request, url);
    const prettyParam = (url.searchParams.get("pretty") || "").toLowerCase();
    const pretty = !(prettyParam === "0" || prettyParam === "false");

    if (mode === "health") {
      return jsonResponse({ status: "ok", source: "cloudflare-worker" }, 200, pretty);
    }

    const { payload, rawCf, safeHeaders } = buildPayload(request, url);

    if (mode === "json") {
      return jsonResponse(payload, 200, pretty);
    }

    if (mode === "raw") {
      return jsonResponse(
        {
          ip: payload.ip,
          ipVersion: payload.ipVersion,
          timestamp: payload.timestamp,
          cf: rawCf,
          headers: safeHeaders,
        },
        200,
        pretty,
      );
    }

    if (mode === "text") {
      return textResponse(payload.ip, 200);
    }

    if (mode === "html") {
      const html = renderHtml(payload, rawCf, url);
      return new Response(request.method === "HEAD" ? null : html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
          Vary: "Accept, User-Agent",
          "X-Content-Type-Options": "nosniff",
          ...CORS_HEADERS,
        },
      });
    }

    return jsonResponse(
      {
        error: "Not Found",
        endpoints: ["/", "/json", "/ip", "/raw", "/health"],
      },
      404,
      pretty,
    );
  },
};
