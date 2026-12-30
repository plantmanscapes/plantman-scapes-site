import http from "node:http";

const COMMUNITY_URL = "https://chat.whatsapp.com/KlzG7qubkBb25fTcP6VQLL";

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store"
  });
  res.end(payload);
}

function fallback(reason) {
  return {
    label: "Talk to our team on WhatsApp",
    reason: reason || "",
    whatsappCommunityUrl: COMMUNITY_URL
  };
}

function successBody(mode, extras) {
  const baseResult = {
    plantName: mode === "design" ? "Courtyard planting" : "Bougainvillea",
    confidence: extras.confidence || "high",
    confidenceScore: extras.confidenceScore == null ? 0.91 : extras.confidenceScore,
    soil: "Well-drained garden soil with compost worked in.",
    watering: "Water deeply when the top soil feels dry.",
    light: "Full sun for most of the day.",
    problems: mode === "health" ? ["Yellowing lower leaves", "Dry leaf edges"] : [],
    actions: mode === "health"
      ? ["Check that water drains freely.", "Remove badly damaged leaves."]
      : ["Confirm the plant name with a clear leaf photo if needed."],
    lusakaSeasonalNote: "In Lusaka, water early in the morning during the hot dry months.",
    designIdeas: mode === "design"
      ? [{
          title: "Shaded courtyard planter",
          description: "Use hardy shrubs and a climber to cool a sunny Lusaka courtyard.",
          recommendedService: "Biophilic Design",
          enquiryLink: "./#enquiry"
        }]
      : []
  };
  return {
    ok: true,
    automatedGuidanceNotice: "This is automated guidance only. A Plantman team member can confirm it with you.",
    mode,
    provider: "mock",
    model: "mock-analyze-photo",
    plantnetCheck: { matched: mode !== "design", source: "mock" },
    result: baseResult,
    fallbackRecommended: !!extras.fallbackRecommended,
    fallback: fallback(extras.fallbackRecommended
      ? "This automated check is not confident enough. Please send the photo in the free WhatsApp Community."
      : "")
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function startMockApi(port = 0) {
  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
      });
      res.end();
      return;
    }
    if (req.method !== "POST" || req.url.split("?")[0] !== "/api/analyze-photo") {
      json(res, 404, { ok: false, errorCode: "NOT_FOUND", message: "Not found", fallback: fallback() });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch (err) {
      json(res, 400, {
        ok: false,
        errorCode: "BAD_JSON",
        message: "Request body must be JSON.",
        fallback: fallback()
      });
      return;
    }
    const required = ["mode", "imageBase64", "mimeType", "note", "turnstileToken", "consentAccepted"];
    for (const key of required) {
      if (!(key in payload)) {
        json(res, 400, {
          ok: false,
          errorCode: "MISSING_FIELD",
          message: "Missing field: " + key,
          fallback: fallback()
        });
        return;
      }
    }
    if (payload.consentAccepted !== true) {
      json(res, 400, {
        ok: false,
        errorCode: "CONSENT_REQUIRED",
        message: "Consent is required.",
        fallback: fallback()
      });
      return;
    }
    if (!["identify", "health", "design"].includes(payload.mode)) {
      json(res, 400, {
        ok: false,
        errorCode: "BAD_MODE",
        message: "Unknown mode.",
        fallback: fallback()
      });
      return;
    }
    const note = String(payload.note || "").toLowerCase();
    if (note.includes("rate-limit") || note.includes("spending-cap")) {
      json(res, 429, {
        ok: false,
        errorCode: "RATE_LIMIT",
        message: "The AI photo check has reached its limit for now.",
        fallback: fallback("Please use the free WhatsApp Community photo help.")
      });
      return;
    }
    if (note.includes("unavailable")) {
      json(res, 503, {
        ok: false,
        errorCode: "UNAVAILABLE",
        message: "The AI photo check is temporarily unavailable.",
        fallback: fallback("Please use the free WhatsApp Community photo help.")
      });
      return;
    }
    const low = note.includes("low-confidence");
    json(res, 200, successBody(payload.mode, {
      fallbackRecommended: low,
      confidence: low ? "low" : "high",
      confidenceScore: low ? 0.32 : 0.91
    }));
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, port: address.port });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8787);
  startMockApi(port).then(({ port: bound }) => {
    console.log("Mock analyze-photo API on http://127.0.0.1:" + bound);
  });
}
