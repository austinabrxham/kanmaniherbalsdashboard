const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

loadEnv(path.join(__dirname, ".env"));

const PORT = Number(process.env.PORT || 3000);
const INTERAKT_API_KEY = process.env.INTERAKT_API_KEY || "";
const DEFAULT_COUNTRY_CODE = process.env.DEFAULT_COUNTRY_CODE || "+91";
const DEFAULT_TRAIT_NAME = process.env.DEFAULT_TRAIT_NAME || "chatbot_status";
const DEFAULT_ACTIVE_VALUE = process.env.DEFAULT_ACTIVE_VALUE || "active";
const DEFAULT_INACTIVE_VALUE = process.env.DEFAULT_INACTIVE_VALUE || "inactive";

const PUBLIC_DIR = path.join(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon"
};

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url, `http://${req.headers.host}`);

    if (requestUrl.pathname.startsWith("/api/")) {
      await handleApi(req, res, requestUrl);
      return;
    }

    await serveStatic(requestUrl.pathname, res);
  } catch (error) {
    sendJson(res, error.statusCode || 500, {
      error: error.statusCode ? "Request failed" : "Unexpected server error",
      detail: error.message,
      responseBody: error.responseBody
    });
  }
});

server.listen(PORT, () => {
  console.log(`Interakt dashboard running at http://localhost:${PORT}`);
});

async function handleApi(req, res, requestUrl) {
  if (requestUrl.pathname === "/api/config" && req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      hasApiKey: Boolean(INTERAKT_API_KEY),
      defaults: {
        countryCode: DEFAULT_COUNTRY_CODE,
        traitName: DEFAULT_TRAIT_NAME,
        activeValue: DEFAULT_ACTIVE_VALUE,
        inactiveValue: DEFAULT_INACTIVE_VALUE
      }
    });
    return;
  }

  if (requestUrl.pathname === "/api/contacts" && req.method === "GET") {
    ensureApiKey();

    const query = (requestUrl.searchParams.get("query") || "").trim();
    const limit = clamp(Number(requestUrl.searchParams.get("limit") || 20), 1, 50);

    const contacts = await searchContacts(query, limit);
    sendJson(res, 200, { ok: true, contacts });
    return;
  }

  if (requestUrl.pathname === "/api/toggle" && req.method === "POST") {
    ensureApiKey();

    const body = await readJsonBody(req);
    const phoneNumber = normalizePhone(body.phoneNumber || "");
    const countryCode = String(body.countryCode || DEFAULT_COUNTRY_CODE).trim();
    const userId = typeof body.userId === "string" ? body.userId.trim() : "";
    const traitName = String(body.traitName || DEFAULT_TRAIT_NAME).trim();
    const activeValue = body.activeValue ?? DEFAULT_ACTIVE_VALUE;
    const inactiveValue = body.inactiveValue ?? DEFAULT_INACTIVE_VALUE;
    const chatbotActive = Boolean(body.chatbotActive);

    if (!traitName) {
      sendJson(res, 400, { error: "Trait name is required." });
      return;
    }

    if (!userId && !phoneNumber) {
      sendJson(res, 400, { error: "Either userId or phoneNumber is required." });
      return;
    }

    const payload = {
      traits: {
        [traitName]: chatbotActive ? activeValue : inactiveValue
      }
    };

    if (userId) {
      payload.userId = userId;
    }

    if (phoneNumber) {
      payload.phoneNumber = phoneNumber;
      payload.countryCode = countryCode;
    }

    const interaktResponse = await interaktFetch(
      "https://api.interakt.ai/v1/public/track/users/",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      }
    );

    sendJson(res, 200, {
      ok: true,
      savedTrait: {
        traitName,
        value: payload.traits[traitName]
      },
      interaktResponse
    });
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

async function searchContacts(query, limit) {
  const normalizedQuery = query.toLowerCase();
  const digitsOnlyQuery = normalizePhone(query);
  const maxPages = normalizedQuery ? (digitsOnlyQuery ? 50 : 20) : 1;
  const pageSize = 100;
  const results = [];
  let offset = 0;
  const broadFilterPayload = {
    filters: [
      {
        trait: "created_at_utc",
        op: "gt",
        val: "2000-01-01T00:00:00.000Z"
      }
    ]
  };

  for (let page = 0; page < maxPages && results.length < limit; page += 1) {
    const response = await interaktFetch(
      `https://api.interakt.ai/v1/public/apis/users/?offset=${offset}&limit=${pageSize}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(broadFilterPayload)
      }
    );

    const contacts = extractContacts(response).map(normalizeContact);
    const matchingContacts = normalizedQuery
      ? contacts.filter((contact) => matchesQuery(contact, normalizedQuery))
      : contacts;
    const rankedContacts = rankContacts(matchingContacts, normalizedQuery, digitsOnlyQuery);

    for (const contact of rankedContacts) {
      if (!results.some((existing) => existing.lookupKey === contact.lookupKey)) {
        results.push(contact);
      }
      if (results.length >= limit) {
        break;
      }
    }

    const hasNextPage = Boolean(
      response?.has_next_page ??
      response?.data?.has_next_page ??
      response?.pagination?.has_next_page
    );

    if (!hasNextPage) {
      break;
    }

    offset += pageSize;
  }

  return results.slice(0, limit);
}

function extractContacts(response) {
  if (Array.isArray(response)) {
    return response;
  }

  const candidates = [
    response?.data?.customers,
    response?.data?.users,
    response?.data?.contacts,
    response?.customers,
    response?.users,
    response?.contacts,
    response?.results,
    response?.data
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }

  return [];
}

function normalizeContact(rawContact) {
  const traits = rawContact?.traits || rawContact?.attributes || {};
  const phoneNumber = normalizePhone(
    rawContact?.phoneNumber ||
    rawContact?.phone_number ||
    rawContact?.contact ||
    rawContact?.phone ||
    rawContact?.waNumber ||
    rawContact?.wa_number ||
    traits?.phoneNumber ||
    traits?.phone_number ||
    traits?.contact ||
    traits?.phone ||
    ""
  );
  const countryCode = String(
    rawContact?.countryCode ||
    rawContact?.country_code ||
    traits?.countryCode ||
    traits?.country_code ||
    DEFAULT_COUNTRY_CODE
  ).trim();
  const userId = String(rawContact?.userId || rawContact?.user_id || "").trim();
  const name = String(
    traits?.name ||
    rawContact?.name ||
    rawContact?.fullName ||
    rawContact?.full_name ||
    ""
  ).trim();

  return {
    raw: rawContact,
    name,
    phoneNumber,
    countryCode,
    userId,
    traits,
    searchBlob: buildSearchBlob(rawContact),
    lookupKey: `${countryCode}-${phoneNumber || userId || name || Math.random()}`
  };
}

function matchesQuery(contact, normalizedQuery) {
  const digitsOnlyQuery = normalizePhone(normalizedQuery);
  const traitPairs = Object.entries(contact.traits || {})
    .map(([key, value]) => `${key}:${value}`)
    .join(" ")
    .toLowerCase();
  const normalizedPhone = normalizePhone(`${contact.countryCode}${contact.phoneNumber}`);

  return [
    contact.name,
    contact.phoneNumber,
    normalizedPhone,
    contact.userId,
    traitPairs,
    contact.searchBlob
  ]
    .filter(Boolean)
    .some((value) => {
      const stringValue = String(value).toLowerCase();
      return stringValue.includes(normalizedQuery) || (digitsOnlyQuery && normalizePhone(stringValue).includes(digitsOnlyQuery));
    });
}

function rankContacts(contacts, normalizedQuery, digitsOnlyQuery) {
  return [...contacts].sort((a, b) => scoreContact(b, normalizedQuery, digitsOnlyQuery) - scoreContact(a, normalizedQuery, digitsOnlyQuery));
}

function scoreContact(contact, normalizedQuery, digitsOnlyQuery) {
  let score = 0;
  const fullPhone = normalizePhone(`${contact.countryCode}${contact.phoneNumber}`);
  const localPhone = normalizePhone(contact.phoneNumber);
  const name = String(contact.name || "").toLowerCase();
  const userId = String(contact.userId || "").toLowerCase();
  const blob = String(contact.searchBlob || "");

  if (digitsOnlyQuery) {
    if (localPhone === digitsOnlyQuery || fullPhone === digitsOnlyQuery) {
      score += 100;
    } else if (fullPhone.endsWith(digitsOnlyQuery) || localPhone.endsWith(digitsOnlyQuery)) {
      score += 70;
    } else if (fullPhone.includes(digitsOnlyQuery) || localPhone.includes(digitsOnlyQuery)) {
      score += 40;
    }
  }

  if (name === normalizedQuery || userId === normalizedQuery) {
    score += 60;
  } else if (name.includes(normalizedQuery) || userId.includes(normalizedQuery)) {
    score += 25;
  }

  if (blob.includes(normalizedQuery)) {
    score += 10;
  }

  return score;
}

function buildSearchBlob(value) {
  const parts = [];

  collectPrimitiveValues(value, parts);
  return parts.join(" ").toLowerCase();
}

function collectPrimitiveValues(value, parts) {
  if (value == null) {
    return;
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    parts.push(String(value));
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectPrimitiveValues(item, parts);
    }
    return;
  }

  if (typeof value === "object") {
    for (const [key, nestedValue] of Object.entries(value)) {
      parts.push(String(key));
      collectPrimitiveValues(nestedValue, parts);
    }
  }
}

async function interaktFetch(url, options) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Basic ${INTERAKT_API_KEY}`,
      ...(options.headers || {})
    }
  });

  const text = await response.text();
  let data;

  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!response.ok) {
    const detail = data?.message || data?.error || text || "Interakt request failed.";
    const error = new Error(detail);
    error.statusCode = response.status;
    error.responseBody = data;
    throw error;
  }

  return data;
}

async function serveStatic(requestPath, res) {
  const safePath = requestPath === "/" ? "/index.html" : requestPath;
  const filePath = path.normalize(path.join(PUBLIC_DIR, safePath));

  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  const exists = fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  if (!exists) {
    sendJson(res, 404, { error: "File not found" });
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const fileContent = await fs.promises.readFile(filePath);

  res.writeHead(200, { "Content-Type": contentType });
  res.end(fileContent);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  const rawBody = Buffer.concat(chunks).toString("utf8").trim();
  return rawBody ? JSON.parse(rawBody) : {};
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function ensureApiKey() {
  if (!INTERAKT_API_KEY) {
    const error = new Error("Missing INTERAKT_API_KEY in .env");
    error.statusCode = 500;
    throw error;
  }
}

function normalizePhone(value) {
  return String(value || "").replace(/[^\d]/g, "");
}

function clamp(value, min, max) {
  if (Number.isNaN(value)) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}
