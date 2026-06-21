const express = require("express");
const https = require("https");

const app = express();
const PORT = process.env.PORT || 3000;

// ZenMux endpoint (OpenAI-compatible)
const ZENMUX_HOST = "api.zenmux.ai";
const ZENMUX_BASE_PATH = "/v1";

// CORS — allow everything
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept, x-api-key, x-requested-with");
  res.setHeader("Access-Control-Max-Age", "86400");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: "10mb" }));

app.get("/", (req, res) => res.json({
  status: "ok",
  backend: "ZenMux (api.zenmux.ai)",
  trigger_words: {
    "!long": "forces min 400 tokens in response (stripped from message automatically)",
  },
  url_params: {
    "?min_tokens=400": "minimum response length in tokens",
    "?system=your+prompt+here": "inject a system prompt at the top",
  }
}));

app.get("/health", (req, res) => res.json({ status: "ok", backend: "ZenMux" }));

app.post("/v1/chat/completions", (req, res) => {
  const authHeader = req.headers["authorization"] || req.headers["x-api-key"] || "";
  const apiKey = authHeader.replace(/^Bearer\s+/i, "").trim();

  if (!apiKey) {
    return res.status(401).json({
      error: { message: "No API key. Put your ZenMux API key in the API Key field.", type: "auth_error" }
    });
  }

  // URL query params
  const minTokensParam = req.query.min_tokens ? parseInt(req.query.min_tokens) : null;
  const systemInject = req.query.system ? decodeURIComponent(req.query.system) : null;

  // Start with the body Janitor AI sent, force stream off
  let body = { ...req.body, stream: false };

  // --- Trigger word detection in the last user message ---
  let triggeredMinTokens = minTokensParam;
  if (body.messages && body.messages.length > 0) {
    const lastMsg = { ...body.messages[body.messages.length - 1] };
    if (lastMsg.role === "user" && typeof lastMsg.content === "string") {

      // !long — force 400 min tokens
      if (lastMsg.content.includes("!long")) {
        triggeredMinTokens = 400;
        lastMsg.content = lastMsg.content.replace(/!long/g, "").trim();
        console.log("→ trigger: !long → min_tokens=400");
      }
    }
    body.messages = [
      ...body.messages.slice(0, -1),
      lastMsg,
    ];
  }

  // Apply min_tokens (from trigger word or URL param)
  if (triggeredMinTokens && !isNaN(triggeredMinTokens)) {
    body.min_tokens = triggeredMinTokens;
  }

  // Inject system prompt from URL param
  if (systemInject) {
    const existing = body.messages || [];
    const hasSystem = existing.length > 0 && existing[0].role === "system";
    if (hasSystem) {
      body.messages = [
        { role: "system", content: systemInject + "\n\n" + existing[0].content },
        ...existing.slice(1),
      ];
    } else {
      body.messages = [
        { role: "system", content: systemInject },
        ...existing,
      ];
    }
    console.log("→ system prompt injected");
  }

  const bodyStr = JSON.stringify(body);
  console.log("→ POST /v1/chat/completions | model:", body.model, "| min_tokens:", body.min_tokens || "unset");

  const options = {
    hostname: ZENMUX_HOST,
    path: `${ZENMUX_BASE_PATH}/chat/completions`,
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Accept": "application/json",
      "Content-Length": Buffer.byteLength(bodyStr),
    },
  };

  const zmReq = https.request(options, (zmRes) => {
    let data = "";
    zmRes.on("data", (chunk) => { data += chunk; });
    zmRes.on("end", () => {
      console.log("← ZenMux status:", zmRes.statusCode, "| body length:", data.length);
      try {
        const parsed = JSON.parse(data);
        res.status(zmRes.statusCode).json(parsed);
      } catch (e) {
        console.error("Failed to parse ZenMux response:", data.slice(0, 200));
        res.status(500).json({
          error: { message: "Failed to parse ZenMux response: " + data.slice(0, 100), type: "proxy_error" }
        });
      }
    });
  });

  zmReq.on("error", (e) => {
    console.error("ZenMux request error:", e.message);
    res.status(500).json({ error: { message: e.message, type: "proxy_error" } });
  });

  zmReq.setTimeout(120000, () => {
    zmReq.destroy();
    res.status(504).json({ error: { message: "Request to ZenMux timed out", type: "timeout" } });
  });

  zmReq.write(bodyStr);
  zmReq.end();
});

// /v1/models so Janitor AI can validate the connection
app.get("/v1/models", (req, res) => {
  const authHeader = req.headers["authorization"] || req.headers["x-api-key"] || "";
  const apiKey = authHeader.replace(/^Bearer\s+/i, "").trim();

  const options = {
    hostname: ZENMUX_HOST,
    path: `${ZENMUX_BASE_PATH}/models`,
    method: "GET",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Accept": "application/json",
    },
  };

  const zmReq = https.request(options, (zmRes) => {
    let data = "";
    zmRes.on("data", (chunk) => { data += chunk; });
    zmRes.on("end", () => {
      try {
        res.status(zmRes.statusCode).json(JSON.parse(data));
      } catch (e) {
        res.status(500).json({ error: "Failed to parse models response" });
      }
    });
  });
  zmReq.on("error", (e) => res.status(500).json({ error: e.message }));
  zmReq.end();
});

app.listen(PORT, () => console.log(`ZenMux proxy running on port ${PORT}`));
