// QvaAlerta: web + cobro premium con QvaPay. Node 18+, sin dependencias.
// Arranca aunque aún no tengas credenciales (así consigues primero la URL pública).
const http = require("http");
const fs = require("fs");
const {
  QVAPAY_APP_ID, QVAPAY_APP_SECRET, TG_TOKEN,
  QVAPAY_BASE = "https://api.qvapay.com",
  QVAPAY_INVOICE_PATH,   // VERIFICAR en la doc "Crear Factura" de QvaPay
  QVAPAY_TX_PATH,        // VERIFICAR: ruta para consultar una transacción (se le añade el id)
  PORT = 3000,
} = process.env;
const PRICE = 3, DAYS = 30, DB = "premium.json";
let db = { premium: {}, pending: {} };
try { db = JSON.parse(fs.readFileSync(DB, "utf8")); } catch {}
const save = () => { try { fs.writeFileSync(DB, JSON.stringify(db)); } catch (e) { console.error(e.message); } };

const page = (t, p) => `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t}</title><body style="font:18px system-ui;max-width:420px;margin:15vh auto;padding:0 20px;text-align:center"><h1>${t}</h1><p>${p}</p><p><a href="/">Volver a QvaAlerta</a></p>`;
const html = (res, body, code = 200) => { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8" }); res.end(body); };
const json = (res, code, o) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
const body = (req) => new Promise((ok, no) => { let s = ""; req.on("data", (c) => { s += c; if (s.length > 1e5) req.destroy(); }); req.on("end", () => { try { ok(JSON.parse(s || "{}")); } catch (e) { no(e); } }); });

const qva = (path, opts = {}) => fetch(QVAPAY_BASE + path, { ...opts, headers: { "Content-Type": "application/json", "app-id": QVAPAY_APP_ID, "app-secret": QVAPAY_APP_SECRET } })
  .then(async (r) => { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.code || b.error || "QvaPay " + r.status); return b.data ?? b; });
const ready = () => QVAPAY_APP_ID && QVAPAY_APP_SECRET && QVAPAY_INVOICE_PATH && QVAPAY_TX_PATH;

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://x");
    if (req.method === "GET" && u.pathname === "/") return html(res, fs.readFileSync("index.html", "utf8"));
    if (req.method === "GET" && u.pathname === "/gracias") return html(res, page("Pago recibido", "Estamos confirmando tu pago con QvaPay. Tu premium se activa en unos segundos."));
    if (req.method === "GET" && u.pathname === "/cancelado") return html(res, page("Pago cancelado", "No se cobró nada. Puedes intentarlo de nuevo cuando quieras."));
    if (req.method === "GET" && u.pathname === "/health") return json(res, 200, { ok: true, cobros: !!ready() });

    if (req.method === "POST" && u.pathname === "/premium/checkout") {
      if (!ready()) return json(res, 503, { error: "Cobros sin configurar" });
      const { userId } = await body(req);
      if (!userId) return json(res, 400, { error: "Falta userId" });
      const remoteId = `prem-${userId}-${Date.now()}`;
      const inv = await qva(QVAPAY_INVOICE_PATH, { method: "POST", body: JSON.stringify({ amount: PRICE, description: "QvaAlerta Premium (1 mes)", remote_id: remoteId }) }); // VERIFICAR campos
      db.pending[remoteId] = { userId, txId: inv.uuid || inv.id }; save();
      return json(res, 200, { payUrl: inv.url || inv.payment_url }); // VERIFICAR campo del enlace
    }

    if (req.method === "POST" && u.pathname === "/qvapay/webhook") {
      const b = await body(req);
      const p = db.pending[b.remote_id || b.data?.remote_id];
      if (!p || !ready()) return json(res, 200, { ok: true });
      const tx = await qva(QVAPAY_TX_PATH + p.txId);     // no confiamos en el aviso: consultamos el estado real
      if (["paid", "completed"].includes(String(tx.status).toLowerCase()) && Number(tx.amount) >= PRICE) { // VERIFICAR estados
        db.premium[p.userId] = Math.max(Date.now(), db.premium[p.userId] || 0) + DAYS * 864e5;
        delete db.pending[b.remote_id || b.data?.remote_id]; save();
      }
      return json(res, 200, { ok: true });
    }

    if (req.method === "GET" && u.pathname === "/premium/status") {
      const until = db.premium[u.searchParams.get("userId")] || 0;
      return json(res, 200, { premium: until > Date.now(), until });
    }
    html(res, page("No encontrado", "Esa página no existe."), 404);
  } catch (e) { console.error(e.message); json(res, 500, { error: "Error interno" }); }
}).listen(PORT, () => console.log("QvaAlerta en el puerto " + PORT));

if (TG_TOKEN && QVAPAY_APP_ID && QVAPAY_APP_SECRET) require("./poller.js");
