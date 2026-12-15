// QvaAlerta: mini-app de QvaPay (login + cobro del premium). Node 18+, sin dependencias.
// Variables: QVAPAY_APP_ID, QVAPAY_APP_SECRET (solo aquí, nunca en el frontend). Opcional: TG_TOKEN.
const http = require("http"), fs = require("fs"), crypto = require("crypto");
const { QVAPAY_APP_ID: APP_ID, QVAPAY_APP_SECRET: APP_SECRET, TG_TOKEN, PORT = 3000 } = process.env;
const PRICE = 3, DAYS = 30, DB = (process.env.DATA_DIR || ".") + "/premium.json";
let db = { premium: {}, pending: {}, users: {} };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DB, "utf8"))); } catch {}
const save = () => { try { fs.writeFileSync(DB, JSON.stringify(db)); } catch (e) { console.error(e.message); } };
const hmac = (k, m) => crypto.createHmac("sha256", k).update(m);
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Identidad: verificación de init_data según la documentación de QvaPay (Identidad del usuario)
function verifyInitData(initData, maxAge = 86400) {
  const p = new URLSearchParams(initData), hash = p.get("hash") || ""; p.delete("hash");
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const key = hmac("QvaPayMiniApp", APP_SECRET).digest();
  const a = Buffer.from(hmac(key, check).digest("hex"), "hex"), b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error("Firma inválida");
  if (Date.now() / 1000 - Number(p.get("auth_date")) > maxAge) throw new Error("init_data caducado");
  if (p.get("app_uuid") !== APP_ID) throw new Error("init_data de otra App");
  return JSON.parse(p.get("user"));
}
// Sesión propia: token firmado con el secret (uuid.expira.firma)
const mkToken = (uuid) => { const p = uuid + "." + (Date.now() + 7 * 864e5); return p + "." + hmac(APP_SECRET, p).digest("hex"); };
const readToken = (req) => {
  const t = (req.headers.authorization || "").slice(7).split(".");
  if (t.length !== 3 || !same(hmac(APP_SECRET, t[0] + "." + t[1]).digest("hex"), t[2]) || Number(t[1]) < Date.now()) return null;
  return t[0];
};
const status = (uuid) => ({ uuid, username: db.users[uuid], premium: (db.premium[uuid] || 0) > Date.now(), until: db.premium[uuid] || 0 });

const raw = (req) => new Promise((ok, no) => { let s = ""; req.on("data", (c) => { s += c; if (s.length > 1e5) { req.destroy(); no(new Error("grande")); } }); req.on("end", () => ok(s)); });
const out = (res, code, o) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
const page = (t, p) => `<!doctype html><html lang="es"><meta charset="utf-8"><meta 
name="viewport" content="width=device-width,initial-scale=1"><title>${t}</title><body style="font:18px system-ui;max-width:420px;margin:15vh auto;padding:0 20px;text-align:center"><h1>${t}</h1><p>${p}</p><p><a href="/">Volver a QvaAlerta</a></p>`;
const html = (res, b, c = 200) => { res.writeHead(c, { "Content-Type": "text/html; charset=utf-8" }); res.end(b); };

http.createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://x").pathname;
    if (req.method === "GET" && path === "/") return html(res, fs.readFileSync("index.html", "utf8"));
    if (req.method === "GET" && path === "/gracias") return html(res, page("Pago recibido", "Estamos confirmando tu pago con QvaPay."));
    if (req.method === "GET" && path === "/cancelado") return html(res, page("Pago cancelado", "No se cobró nada."));
    if (req.method === "GET" && path === "/health") return out(res, 200, { ok: true, cobros: !!(APP_ID && APP_SECRET) });
    if (req.method === "GET" && path === "/icon.png") { res.writeHead(200, { "Content-Type": "image/png" }); return res.end(fs.readFileSync("icon.png")); }
    if (!APP_ID || !APP_SECRET) return out(res, 503, { error: "Servidor sin credenciales" });

    if (req.method === "POST" && path === "/api/login") {
      let user; try { user = verifyInitData(await raw(req)); } catch { return out(res, 401, { error: "Firma inválida" }); }
      db.users[user.uuid] = user.username || "usuario"; save();
      return out(res, 200, Object.assign({ token: mkToken(user.uuid) }, status(user.uuid)));
    }
    if (req.method === "GET" && path === "/api/me") {
      const uuid = readToken(req); if (!uuid) return out(res, 401, { error: "Sesión inválida" });
      return out(res, 200, status(uuid));
    }
    if (req.method === "POST" && path === "/api/orders") {
      const uuid = readToken(req); if (!uuid) return out(res, 401, { error: "Sesión inválida" });
      const remote_id = `prem-${uuid}-${Date.now()}`;
      db.pending[remote_id] = { uuid }; save();   // antes de crear la factura: en Modo prueba el webhook llega al instante
      const r = await fetch("https://api.qvapay.com/v2/create_invoice", {
        method: "POST", headers: { "Content-Type": "application/json", "app-id": APP_ID, "app-secret": APP_SECRET },
        body: JSON.stringify({ amount: PRICE, description: "QvaAlerta Premium (30 días)", remote_id }),
      });
      const inv = await r.json().catch(() => ({}));
      if (!r.ok || !inv.transaction_uuid) { delete db.pending[remote_id]; save(); console.error("create_invoice", r.status, JSON.stringify(inv).slice(0, 200)); return out(res, 502, { error: "No se pudo crear la factura" }); }
      return out(res, 200, { invoice_uuid: inv.transaction_uuid });
    }
    if (req.method === "POST" && path === "/qvapay/webhook") {   // única fuente de verdad del pago
      const body = await raw(req);
      if (!same("sha256=" + hmac(APP_SECRET, body).digest("hex"), req.headers["x-qvapay-signature"] || "")) return out(res, 401, { error: "Firma inválida" });
      let ev = {}; try { ev = JSON.parse(body); } catch {}
      const p = db.pending[ev.remote_id];
      if (ev.status === "paid" && p) {
        db.premium[p.uuid] = Math.max(Date.now(), db.premium[p.uuid] || 0) + DAYS * 864e5;
        delete db.pending[ev.remote_id]; save();
      }
      return out(res, 200, { ok: true });
    }
    out(res, 404, { error: "No encontrado" });
  } catch (e) { console.error(e.message); out(res, 500, { error: "Error interno" }); }
}).listen(PORT, () => console.log("QvaAlerta en el puerto " + PORT));

if (TG_TOKEN && APP_ID && APP_SECRET) require("./poller.js");
