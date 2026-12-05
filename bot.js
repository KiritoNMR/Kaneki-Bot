const express = require('express');
const pino = require('pino');
const fs = require('fs');
const {
  default: makeWASocket, useMultiFileAuthState,
  DisconnectReason, fetchLatestBaileysVersion,
  BufferJSON, initAuthCreds, proto
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const { MongoClient } = require('mongodb');

const app = express();
app.get('/', (_req, res) => res.send('Kaneki está funcionando.'));
app.get('/health', (_req, res) => res.json({ ok: true, bot: 'Kaneki' }));
app.listen(process.env.PORT || 3000, () => console.log('Servidor web activo'));

const ADMIN = (process.env.ADMIN_NUMBER || '').replace(/\D/g, '');
const PHONE_NUMBER = (process.env.PHONE_NUMBER || '').replace(/\D/g, '');
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GROQ_KEY = process.env.GROQ_API_KEY || '';
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const AUTH_DIR = process.env.AUTH_DIR || 'auth';
const MONGODB_URI = process.env.MONGODB_URI || '';
const MONGODB_DB = process.env.MONGODB_DB || 'kaneki';
const logger = pino({ level: 'warn' });
let enabled = true;
let starting = false;

function numberOf(jid = '') {
  return jid.split('@')[0].split(':')[0].replace(/\D/g, '');
}
function messageText(m) {
  const x = m?.message;
  return (x?.conversation || x?.extendedTextMessage?.text ||
    x?.imageMessage?.caption || x?.videoMessage?.caption || '').trim();
}

let activeModel = MODEL;

// Si el modelo configurado ya no existe (error 404), busca solo el Flash más reciente disponible.
async function discoverGeminiModel() {
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(GEMINI_KEY)}`,
    { signal: AbortSignal.timeout(15000) }
  );
  if (!r.ok) throw new Error(`Gemini lista de modelos HTTP ${r.status}`);
  const d = await r.json();
  const names = (d.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => String(m.name || '').replace(/^models\//, ''))
    .filter(n => /^gemini-\d+(\.\d+)?-flash$/.test(n));
  const ver = n => parseFloat(n.match(/\d+(\.\d+)?/)[0]);
  names.sort((a, b) => ver(b) - ver(a));
  return names[0] || null;
}

async function gemini(prompt) {
  if (!GEMINI_KEY) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`;
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 700 } }),
      signal: AbortSignal.timeout(25000)
    });
    if (r.status === 404 && attempt === 0) {
      const found = await discoverGeminiModel();
      if (found && found !== activeModel) {
        console.log(`Modelo ${activeModel} no existe. Usando ${found}.`);
        activeModel = found;
        continue;
      }
    }
    if (!r.ok) throw new Error(`Gemini HTTP ${r.status} (modelo ${activeModel})`);
    const d = await r.json();
    return d.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim() || null;
  }
  return null;
}
async function groq(prompt) {
  if (!GROQ_KEY) return null;
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }], max_tokens: 700 }),
    signal: AbortSignal.timeout(25000)
  });
  if (!r.ok) throw new Error(`Groq HTTP ${r.status}`);
  const d = await r.json();
  return d.choices?.[0]?.message?.content?.trim() || null;
}
async function askAI(prompt) {
  if (!GEMINI_KEY && !GROQ_KEY) console.error('No hay GEMINI_API_KEY ni GROQ_API_KEY configuradas en Render.');
  try { const a = await gemini(prompt); if (a) return a; }
  catch (e) { console.error('Gemini:', e.message); }
  try { const a = await groq(prompt); if (a) return a; }
  catch (e) { console.error('Groq:', e.message); }
  return 'Ahora mismo no puedo conectar con mis servicios de IA. Inténtalo más tarde.';
}

// Guarda la sesión de WhatsApp en MongoDB para no tener que vincular de nuevo
// cuando Render reinicia o redespliega el servicio.
let mongoClient = null;
async function getAuthCollection() {
  if (!mongoClient) {
    mongoClient = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
    await mongoClient.connect();
    console.log('Conectado a MongoDB.');
  }
  return mongoClient.db(MONGODB_DB).collection('auth');
}

async function useMongoAuthState(col) {
  const write = (data, id) => col.replaceOne(
    { _id: id },
    JSON.parse(JSON.stringify(data, BufferJSON.replacer)),
    { upsert: true }
  );
  const read = async (id) => {
    const doc = await col.findOne({ _id: id });
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return JSON.parse(JSON.stringify(rest), BufferJSON.reviver);
  };

  const creds = (await read('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(ids.map(async (id) => {
            let value = await read(`${type}-${id}`);
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            data[id] = value;
          }));
          return data;
        },
        set: async (data) => {
          const ops = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const key = `${category}-${id}`;
              if (value) {
                ops.push({ replaceOne: {
                  filter: { _id: key },
                  replacement: JSON.parse(JSON.stringify(value, BufferJSON.replacer)),
                  upsert: true
                } });
              } else {
                ops.push({ deleteOne: { filter: { _id: key } } });
              }
            }
          }
          if (ops.length) await col.bulkWrite(ops);
        }
      }
    },
    saveCreds: () => write(creds, 'creds')
  };
}

async function startBot() {
  if (starting) return;
  starting = true;
  try {
    let state, saveCreds;
    if (MONGODB_URI) {
      ({ state, saveCreds } = await useMongoAuthState(await getAuthCollection()));
    } else {
      console.log('MONGODB_URI no está definida: la sesión se guarda en archivos (se pierde al reiniciar en Render gratis).');
      fs.mkdirSync(AUTH_DIR, { recursive: true });
      ({ state, saveCreds } = await useMultiFileAuthState(AUTH_DIR));
    }
    let version;
    try { version = (await fetchLatestBaileysVersion()).version; } catch {}
    const sock = makeWASocket({
      version, auth: state, logger,
      markOnlineOnConnect: false, syncFullHistory: false,
      browser: ['Ubuntu', 'Chrome', '20.0.04']
    });
    sock.ev.on('creds.update', saveCreds);
    let pairingRequested = false;
    sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
      if (connection === 'open') {
        console.log('✅ Kaneki conectado a WhatsApp.');
        starting = false;
      }
      if (connection === 'connecting' && !state.creds.registered && PHONE_NUMBER && !pairingRequested) {
        pairingRequested = true;
        // Espera a que el WebSocket de WhatsApp termine de abrirse.
        setTimeout(async () => {
          if (state.creds.registered) return;
          try {
            const pairingCode = await sock.requestPairingCode(PHONE_NUMBER);
            console.log('🔐 Código de vinculación de Kaneki:', pairingCode);
            console.log('En WhatsApp: Dispositivos vinculados > Vincular un dispositivo > Vincular con número de teléfono.');
          } catch (e) {
            pairingRequested = false;
            console.error('No se pudo generar el código de vinculación:', e.message);
          }
        }, 5000);
      }
      if (connection === 'close') {
        const code = new Boom(lastDisconnect?.error)?.output?.statusCode;
        console.log('Conexión cerrada. Código:', code || 'desconocido');
        starting = false;
        if (code !== DisconnectReason.loggedOut) setTimeout(startBot, 5000);
        else console.log('Sesión cerrada. Hay que volver a vincular WhatsApp.');
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        try {
          if (!msg.message || msg.key.fromMe) continue;
          const chat = msg.key.remoteJid;
          if (!chat || chat === 'status@broadcast') continue;
          const text = messageText(msg);
          if (!text) continue;
          if (text.startsWith('/')) console.log('Comando recibido:', text.slice(0, 40), '| chat:', chat.split('@')[1]);
          const sender = chat.endsWith('@g.us') ? (msg.key.participant || '') : chat;
          const isAdmin = !!ADMIN && numberOf(sender) === ADMIN;
          const cmd = text.trim();
          const lower = cmd.toLowerCase();

          if (lower === '/bot on' || lower === '/bot off') {
            if (!isAdmin) {
              await sock.sendMessage(chat, { text: '⛔ Solo el administrador configurado puede usar este comando.' }, { quoted: msg });
              continue;
            }
            enabled = lower.endsWith('on');
            await sock.sendMessage(chat, { text: enabled ? '✅ Kaneki está activado.' : '⏸️ Kaneki está pausado.' }, { quoted: msg });
            continue;
          }
          if (!enabled) continue;
          if (lower === '/hola') {
            await sock.sendMessage(chat, { text: '¡Hola! 👋 Soy Kaneki. ¿En qué puedo ayudarte?' }, { quoted: msg });
          } else if (lower === '/ayuda') {
            await sock.sendMessage(chat, { text: '🤖 *KANEKI — AYUDA*\n\n/hola — Saludar\n/ayuda — Ver comandos\n/ia tu pregunta — Hablar con la IA' }, { quoted: msg });
          } else if (lower === '/ia' || lower.startsWith('/ia ')) {
            const prompt = cmd.slice(3).trim();
            if (!prompt) {
              await sock.sendMessage(chat, { text: 'Escribe tu pregunta después de /ia. Ejemplo: /ia ¿Qué es el sistema solar?' }, { quoted: msg });
              continue;
            }
            await sock.sendMessage(chat, { text: '🧠 Déjame pensarlo...' }, { quoted: msg });
            await sock.sendMessage(chat, { text: await askAI(prompt) }, { quoted: msg });
          }
        } catch (e) { console.error('Error procesando mensaje:', e.message); }
      }
    });
  } catch (e) {
    console.error('No se pudo iniciar Kaneki:', e);
    starting = false;
    setTimeout(startBot, 10000);
  }
}
startBot();
