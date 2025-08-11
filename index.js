import 'dotenv/config';
import express from 'express';
import morgan from 'morgan';
import { WebSocketServer } from 'ws';
import twilio from 'twilio';

const {
  PORT = 3000,
  TWILIO_ACCOUNT_SID,
  TWILIO_AUTH_TOKEN,
  TWILIO_FROM_NUMBER,
  TWIML_MODE = 'say', // 'say' or 'stream'
} = process.env;

if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM_NUMBER) {
  console.warn('[warn] Missing Twilio envs. /twilio/call will fail until set.');
}

const app = express();
app.use(express.json());
app.use(morgan('tiny'));

const client = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);

// --- health ---
app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'voice-gateway', ts: new Date().toISOString() });
});

// --- outbound call: POST /twilio/call ---
/**
 * Body shape (from n8n):
 * {
 *   "lead": { "name": "vicky", "phone_raw": "+19165988052" },
 *   "campaign": { "calendly_url": "...", "transfer_number": "+19189023202" }
 * }
 */
app.post('/twilio/call', async (req, res) => {
  try {
    const { lead = {}, campaign = {} } = req.body || {};
    const to = String(lead.phone_raw || lead.phone || '').trim();
    if (!to) {
      return res.status(400).json({ ok: false, error: 'Missing lead.phone_raw' });
    }
    if (!TWILIO_FROM_NUMBER) {
      return res.status(500).json({ ok: false, error: 'TWILIO_FROM_NUMBER not set' });
    }

    // Pass context via query so TwiML has it
    const qs = new URLSearchParams({
      name: lead.name || '',
      calendly: campaign.calendly_url || '',
      transfer: campaign.transfer_number || '',
      // flip media stream on/off per-deploy env
      mode: TWIML_MODE
    }).toString();

    const url = `${req.protocol}://${req.get('host')}/twilio/voice?${qs}`;

    const call = await client.calls.create({
      to,
      from: TWILIO_FROM_NUMBER,
      url, // TwiML webhook
      machineDetection: 'Enable', // optional; helps tag voicemail later
      timeLimit: 600 // 10 min safety
    });

    return res.json({ ok: true, sid: call.sid, to, from: TWILIO_FROM_NUMBER, url });
  } catch (err) {
    console.error('create call error:', err);
    const msg = err?.message || String(err);
    return res.status(500).json({ ok: false, error: msg });
  }
});

// --- TwiML: POST/GET /twilio/voice ---
/**
 * V1 default: simple <Say> so we can prove real calls.
 * To enable media streams, set TWIML_MODE=stream or pass ?mode=stream
 */
app.all('/twilio/voice', (req, res) => {
  const VoiceResponse = twilio.twiml.VoiceResponse;
  const twiml = new VoiceResponse();

  const mode = (req.query.mode || TWIML_MODE || 'say').toString();
  const name = (req.query.name || 'there').toString();
  const calendly = (req.query.calendly || '').toString();

  if (mode === 'stream') {
    // Media Streams ON (stub WS)
    const wsUrl = new URL(`${req.protocol === 'https' ? 'wss' : 'ws'}://${req.get('host')}/twilio/stream`);
    // pass along some context
    wsUrl.searchParams.set('name', name);
    wsUrl.searchParams.set('calendly', calendly);

    const start = twiml.start();
    start.stream({ url: wsUrl.toString(), track: 'inbound_track' });

    // Optional greeting before handing to the stream
    twiml.say({ voice: 'Polly.Joanna' }, `Hi ${name}. One moment while I connect you.`);
  } else {
    // Simple V1: prove call works
    const line = calendly
      ? `Hi ${name}. This is a quick test call from our system. I just texted you a calendar link. Goodbye.`
      : `Hi ${name}. This is a quick test call from our system. Goodbye.`;
    twiml.say(line);
    twiml.hangup();
  }

  res.type('text/xml').send(twiml.toString());
});

// --- (optional) inbound call webhook for completeness ---
app.post('/twilio/voice/inbound', (req, res) => {
  const VoiceResponse = twilio.twiml.VoiceResponse;
  const twiml = new VoiceResponse();
  twiml.say('Thanks for calling. Please reach us at our website. Goodbye.');
  twiml.hangup();
  res.type('text/xml').send(twiml.toString());
});

// --- placeholder events endpoints (for later n8n logging) ---
app.post('/events/call_ended', (req, res) => {
  console.log('call_ended:', req.body);
  res.json({ ok: true });
});

const server = app.listen(Number(PORT), () => {
  console.log(`[voice-gateway] listening on port ${PORT}`);
});

// --- WebSocket server (stub) for /twilio/stream ---
const wss = new WebSocketServer({ noServer: true });

wss.on('connection', (ws, request) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const name = url.searchParams.get('name') || 'there';
  const calendly = url.searchParams.get('calendly') || '';

  console.log('WS connected: lead=%s calendly=%s', name, calendly);

  ws.on('message', (data) => {
    // Twilio will send JSON frames (media, start, mark, stop)
    // For now we just log frame types to validate connectivity.
    try {
      const msg = JSON.parse(data.toString());
      if (msg.event === 'start') {
        console.log('Twilio stream start:', msg.start);
      } else if (msg.event === 'media') {
        // msg.media.payload is base64 PCM — ignore for now
      } else if (msg.event === 'stop') {
        console.log('Twilio stream stop.');
        ws.close();
      } else {
        console.log('Twilio event:', msg.event);
      }
    } catch {
      console.log('WS non-JSON frame length:', data.length);
    }
  });

  ws.on('close', () => console.log('WS closed'));
});

server.on('upgrade', (request, socket, head) => {
  const { url } = request;
  if (url && url.startsWith('/twilio/stream')) {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

