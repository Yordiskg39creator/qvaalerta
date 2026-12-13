// QvaAlerta: vigila el P2P de QvaPay y avisa por Telegram. Node 18+, sin dependencias.
// Uso: QVAPAY_APP_ID=... QVAPAY_APP_SECRET=... TG_TOKEN=... node qvaalerta-poller.js
//
// MVP sin pagar el feed: UNA sola consulta cada 6 s sirve a todos los usuarios
// (12 por minuto, bajo el límite de 25 por minuto del listado P2P).
// Cuando haya suscriptores, cambia a /v2/p2p/stream (feed de pago) para avisar sin demora.
// Lo marcado con VERIFICAR no aparece en la documentación que pude leer: compáralo con una respuesta real.

const fs = require("fs");
const { QVAPAY_APP_ID, QVAPAY_APP_SECRET, TG_TOKEN } = process.env;
if (!QVAPAY_APP_ID || !QVAPAY_APP_SECRET || !TG_TOKEN) { console.error("Faltan variables de entorno"); process.exit(1); }

const BASE = "https://api.qvapay.com";
const FREE_DELAY = 10 * 60 * 1000;       // plan gratis: aviso 10 min tarde
const seen = new Set();                  // ofertas ya procesadas
const queue = [];                        // avisos retenidos del plan gratis

// alerts.json: [{ "chatId": 123, "coin": "BANK_CUP", "type": "sell", "cmp": "gte", "rate": 500, "premium": false }]
// "type" es el mismo valor que el parámetro type del listado P2P; "cmp" gte = tasa >= rate, lte = tasa <= rate.
const alerts = () => { try { return JSON.parse(fs.readFileSync("alerts.json", "utf8")); } catch { return []; } };

const tg = (chat_id, text) =>
  fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id, text }),
  }).catch((e) => console.error("Telegram:", e.message));

async function listOffers(coin, type) {
  const url = `${BASE}/p2p?take=50&page=1&type=${type}&coin=${coin}&orderBy=best_rate&orderType=desc`;
  const r = await fetch(url, { headers: { "app-id": QVAPAY_APP_ID, "app-secret": QVAPAY_APP_SECRET } });
  if (!r.ok) throw new Error("QvaPay " + r.status);
  const b = await r.json();
  return Array.isArray(b) ? b : b.data || b.p2p || b.offers || []; // VERIFICAR forma de la respuesta
}

const rateOf = (o) => Number(o.receive) / Number(o.amount);        // VERIFICAR: tasa = receive / amount

async function tick() {
  const list = alerts();
  const groups = [...new Set(list.map((a) => a.coin + "|" + a.type))];
  for (const g of groups) {
    const [coin, type] = g.split("|");
    let offers;
    try { offers = await listOffers(coin, type); } catch (e) { console.error(e.message); continue; }
    for (const o of offers) {
      const id = o.uuid || o.id;                                   // VERIFICAR
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const rate = rateOf(o);
      if (!isFinite(rate)) continue;
      for (const a of list) {
        if (a.coin !== coin || a.type !== type) continue;
        if (!(a.cmp === "gte" ? rate >= a.rate : rate <= a.rate)) continue;
        const msg = `QvaAlerta: oferta ${coin} a ${rate.toFixed(2)} (tu alerta: ${a.cmp === "gte" ? "desde" : "hasta"} ${a.rate}).`;
        if (a.premium) tg(a.chatId, msg + " Aviso al instante.");
        else queue.push({ at: Date.now() + FREE_DELAY, chatId: a.chatId, msg: msg + " Aviso con 10 min de retraso: con premium llega al instante." });
      }
    }
  }
}

setInterval(() => {                       // libera los avisos del plan gratis cuando les toca
  const now = Date.now();
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].at <= now) { const q = queue.splice(i, 1)[0]; tg(q.chatId, q.msg); }
}, 15000);

setInterval(() => tick().catch((e) => console.error(e.message)), 6000);
setInterval(() => { if (seen.size > 5000) seen.clear(); }, 3600000);   // evita crecer sin límite
console.log("QvaAlerta vigilando el P2P");
