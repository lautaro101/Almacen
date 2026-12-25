import { sesion } from "./auth.js";
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const txt = t => b64(new TextEncoder().encode(t));
const ALG = { name: "ECDSA", namedCurve: "P-256" };
const leer = async (env, k) => (await env.DB.prepare("SELECT v FROM config WHERE k = ?").bind(k).first())?.v;

// las claves VAPID se crean solas la primera vez y quedan en la base
async function claves(env) {
  let c = await leer(env, "vapid");
  if (!c) {
    const par = await crypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
    const nueva = JSON.stringify({ pub: b64(await crypto.subtle.exportKey("raw", par.publicKey)), priv: await crypto.subtle.exportKey("jwk", par.privateKey) });
    await env.DB.prepare("INSERT OR IGNORE INTO config (k, v) VALUES ('vapid', ?)").bind(nueva).run();
    c = await leer(env, "vapid");
  }
  return JSON.parse(c);
}

// manda un push sin contenido; el teléfono después pide el texto
export async function avisar(env, texto, menos = "", ir = "", solo = "") {
  // se guardan los últimos avisos para que no se pisen entre sí
  const previos = JSON.parse(await leer(env, "avisos") || "[]").filter(a => a.id > Date.now() - 86400000);
  const id = Math.max(Date.now(), (previos.at(-1)?.id || 0) + 1);
  await env.DB.prepare("INSERT OR REPLACE INTO config (k, v) VALUES ('avisos', ?)").bind(JSON.stringify([...previos, { id, texto, menos, ir, solo }].slice(-20))).run();
  let enviados = 0;
  const subs = (await env.DB.prepare("SELECT endpoint FROM suscripciones WHERE usuario <> ? AND (? = '' OR endpoint = ?)").bind(menos, solo, solo).all()).results;
  if (!subs.length) return 0;
  const { pub, priv } = await claves(env), llave = await crypto.subtle.importKey("jwk", priv, ALG, false, ["sign"]), firmas = new Map();
  for (const { endpoint } of subs) {
    try {
      const aud = new URL(endpoint).origin;
      if (!firmas.has(aud)) {
        const datos = txt(JSON.stringify({ typ: "JWT", alg: "ES256" })) + "." + txt(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 43200, sub: "mailto:avisos@example.com" }));
        firmas.set(aud, datos + "." + b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, llave, new TextEncoder().encode(datos))));
      }
      const r = await fetch(endpoint, { method: "POST", headers: { TTL: "86400", Urgency: "high", Authorization: `vapid t=${firmas.get(aud)}, k=${pub}` } });
      if (r.ok) enviados++;
      if (r.status === 404 || r.status === 410) await env.DB.prepare("DELETE FROM suscripciones WHERE endpoint = ?").bind(endpoint).run();
    } catch (e) { console.log("push", e.message); }
  }
  return enviados;
}

async function resumen(env) {
  const hoy = Date.now() - 3 * 3600000;   // hora argentina
  const dia = n => new Date(hoy + n * 86400000).toISOString().slice(0, 10);
  const pedidos = (await env.DB.prepare("SELECT datos FROM pedidos WHERE activo = 1").all()).results.map(x => JSON.parse(x.datos))
    .filter(p => /^\d{4}-\d\d-\d\d$/.test(p.fin) && !["Terminado", "Entregado"].includes(p.estado));
  const vencidos = pedidos.filter(p => p.fin < dia(0)).length, pronto = pedidos.filter(p => p.fin >= dia(0) && p.fin <= dia(3)).length;
  const reponer = (await env.DB.prepare("SELECT COUNT(*) AS n FROM piezas WHERE activo = 1 AND stock <= minimo").first()).n;
  const partes = [vencidos && `Pedidos vencidos: ${vencidos}`, pronto && `Por vencer: ${pronto}`, reponer && `Piezas para reponer: ${reponer}`].filter(Boolean);
  return partes.join(" · ");
}

const POR_DEFECTO = [{ hora: "08:00", dias: "lv", texto: "" }];
const lista = async env => JSON.parse(await leer(env, "recordatorios") || "null") || POR_DEFECTO;

// corre cada 5 minutos y manda los recordatorios que caen en ese tramo (hora argentina)
export async function revisar(env, momento) {
  const d = new Date(momento - 3 * 3600000), ahora = d.getUTCHours() * 60 + d.getUTCMinutes(), dia = d.getUTCDay();
  const tocan = (await lista(env)).filter(r => {
    const [h, m] = r.hora.split(":").map(Number), pasaron = ahora - (h * 60 + m);
    return pasaron >= 0 && pasaron < 5 && (r.dias === "todos" || (dia >= 1 && dia <= (r.dias === "ls" ? 6 : 5)));
  });
  if (!tocan.length) return;
  const partes = tocan.map(r => r.texto).filter(Boolean);
  if (tocan.some(r => !r.texto)) partes.push(await resumen(env));
  const texto = partes.filter(Boolean).join(" · ");
  const ir = /vencidos/.test(texto) ? "venc" : /Por vencer/.test(texto) ? "pronto" : /reponer/.test(texto) ? "rep" : "";
  if (texto) await avisar(env, texto, "", ir);
}

export async function recordatorios(request, env) {
  if (!await sesion(request, env)) return json({ error: "no_autorizado" }, 401);
  if (request.method === "POST") {
    let b; try { b = await request.json(); } catch { return json({ error: "Pedido inválido" }, 400); }
    if (!Array.isArray(b) || b.length > 20) return json({ error: "Pedido inválido" }, 400);
    const l = b.filter(r => /^([01]\d|2[0-3]):[0-5]\d$/.test(r?.hora))
      .map(r => ({ hora: r.hora, dias: ["lv", "ls", "todos"].includes(r.dias) ? r.dias : "lv", texto: String(r.texto || "").slice(0, 120) }));
    await env.DB.prepare("INSERT OR REPLACE INTO config (k, v) VALUES ('recordatorios', ?)").bind(JSON.stringify(l)).run();
  }
  return json(await lista(env));
}

export async function push(request, env) {
  if (request.method === "GET") return json({ clave: (await claves(env)).pub });
  let b; try { b = await request.json(); } catch { return json({ error: "Pedido inválido" }, 400); }
  const endpoint = String(b?.endpoint || "");
  if (!endpoint.startsWith("https://") || endpoint.length > 1000) return json({ error: "Pedido inválido" }, 400);
  if (request.method === "PUT") {   // el service worker pide el texto del aviso
    const sub = await env.DB.prepare("SELECT usuario FROM suscripciones WHERE endpoint = ?").bind(endpoint).first();
    if (!sub) return json({ error: "no_autorizado" }, 401);
    const avisos = JSON.parse(await leer(env, "avisos") || "[]").filter(a => a.id > Date.now() - 86400000 && a.menos !== sub.usuario && (!a.solo || a.solo === endpoint));
    return json({ avisos: avisos.map(({ id, texto, ir }) => ({ id, texto, ir })) });
  }
  const usuario = await sesion(request, env);
  if (!usuario) return json({ error: "no_autorizado" }, 401);
  if (b.probar) {
    const n = await avisar(env, "Aviso de prueba: las notificaciones funcionan", "", "", endpoint);
    return n ? json({ ok: true }) : json({ error: "No se pudo enviar. Volvé a activar los avisos." }, 502);
  }
  if (request.method === "DELETE") await env.DB.prepare("DELETE FROM suscripciones WHERE endpoint = ?").bind(endpoint).run();
  else await env.DB.prepare("INSERT OR REPLACE INTO suscripciones (endpoint, usuario) VALUES (?, ?)").bind(endpoint, usuario).run();
  return json({ ok: true });
}
