export interface Env {
  CallSession: DurableObjectNamespace;
  TWILIO_ACCOUNT_SID: string;
  TWILIO_AUTH_TOKEN: string;
  TWILIO_FROM_NUMBER: string;
  ELEVENLABS_API_KEY: string;
  ELEVENLABS_AGENT_ID: string;
  TRANSFER_NUMBER: string;
  N8N_WEBHOOK_URL_OUTCOME: string;
  N8N_WEBHOOK_URL_DNC: string;
}

export class CallSession {
  state: DurableObjectState;
  env: Env;
  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }
  async fetch(_req: Request): Promise<Response> {
    return new Response("CallSession DO alive", { status: 200 });
// src/worker.ts

export interface Env {
  TWILIO_ACCOUNT_SID: string;
  TWILIO_AUTH_TOKEN: string;
  TWILIO_FROM_NUMBER: string;
}

export default {
  async fetch(req: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    // ----- POST /twilio/call  ------------------------------------------------
    if (url.pathname === "/twilio/call" && req.method === "POST") {
      const { lead, campaign } = await safeJson(req);
      const to = lead?.phone_raw as string | undefined;

      // basic input/env checks
      if (!to) return json({ ok: false, error: "Missing lead.phone_raw" }, 400);
      if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM_NUMBER) {
        return json({ ok: false, error: "Missing Twilio envs" }, 500);
      }

      // Build TwiML URL back to this Worker
      const voiceUrl = `https://${url.host}/twilio/voice`;

      // Create the call via Twilio REST API
      const params = new URLSearchParams({
        From: env.TWILIO_FROM_NUMBER,
        To: to,
        Url: voiceUrl,
      });

      console.log("Creating Twilio call", {
        sid: env.TWILIO_ACCOUNT_SID.slice(0, 6) + "...",
        to,
        from: env.TWILIO_FROM_NUMBER,
        voiceUrl,
      });

      const twilioRes = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Calls.json`,
        {
          method: "POST",
          headers: {
            Authorization:
              "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`),
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: params,
        }
      );

      const bodyText = await twilioRes.text();
      console.log("Twilio response", twilioRes.status, bodyText.slice(0, 400));

      // Surface Twilio errors so n8n/curl shows the real reason
      if (!twilioRes.ok) {
        return json({ ok: false, status: twilioRes.status, body: bodyText }, 502);
      }

      // Pass Twilio JSON (contains real CA... SID)
      return new Response(bodyText, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    // ----- GET/POST /twilio/voice  ------------------------------------------
    // Minimal TwiML so the test call speaks and hangs up.
    if (url.pathname === "/twilio/voice") {
      const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say>Test call from the voice gateway. This proves the create call works. Goodbye.</Say>
</Response>`;
      return xml(twiml);
    }

    // ----- WS /twilio/stream (stub for now) ---------------------------------
    if (url.pathname === "/twilio/stream") {
      const upgradeHeader = req.headers.get("Upgrade") || "";
      if (upgradeHeader.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket", { status: 426 });
      }
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      server.accept();
      server.send(JSON.stringify({ ok: true, msg: "WS established (stub). Closing soon." }));
      server.close(1000, "stub done");
      // @ts-ignore - CF Workers Response init
      return new Response(null, { status: 101, webSocket: client });
    }

    // ----- health ------------------------------------------------------------
    if (url.pathname === "/health") {
      return json({ ok: true, service: "voice-gateway" });
    }

    return new Response("Not found", { status: 404 });
  },
};

// ---------------------- helpers ---------------------------------------------

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function xml(twiml: string, status = 200): Response {
  return new Response(twiml, {
    status,
    headers: { "content-type": "text/xml" },
  });
}

async function safeJson(req: Request) {
  try {
    return await req.json();
  } catch {
    return {};
  }
}
