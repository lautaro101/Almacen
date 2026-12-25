const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const sha = async t => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map(x => x.toString(16).padStart(2, "0")).join("");
const azar = () => crypto.randomUUID() + crypto.randomUUID();
const bearer = r => (r.headers.get("authorization") || "").slice(7);

// código de recuperación: se muestra una sola vez y se guarda solo su huella
async function nuevoCodigo(env, u) {
  const c = [...crypto.getRandomValues(new Uint8Array(8))].map(x => x.toString(16).padStart(2, "0")).join("").toUpperCase();
  await env.DB.prepare("INSERT OR REPLACE INTO recuperacion (usuario, hash) VALUES (?,?)").bind(u, await sha(u + c)).run();
  return c.match(/.{4}/g).join("-");
}
async function fallar(env, f) {
  const n = f.fallos + 1;
  await env.DB.prepare("UPDATE usuarios SET fallos = ?, bloqueado = ? WHERE usuario = ?").bind(n % 5, n >= 5 ? Date.now() + 900000 : 0, f.usuario).run();
}

export async function sesion(request, env) {
  const f = await env.DB.prepare("SELECT usuario FROM sesiones WHERE token = ? AND vence > ?").bind(await sha(bearer(request)), Date.now()).first();
  return f?.usuario;
}

export async function login(request, env) {
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM sesiones WHERE token = ?").bind(await sha(bearer(request))).run();
    return json({ ok: true });
  }
  if (request.method === "GET") return json({ ok: true });
  if (request.method !== "POST") return json({ error: "Método no permitido" }, 405);
  let b; try { b = await request.json(); } catch { return json({ error: "Pedido inválido" }, 400); }
  if (b?.accion === "codigo") {   // con la sesión abierta y la contraseña actual
    const yo = await sesion(request, env);
    const f = yo && await env.DB.prepare("SELECT * FROM usuarios WHERE usuario = ?").bind(yo).first();
    if (!f) return json({ error: "Volvé a iniciar sesión" }, 401);
    if (f.bloqueado > Date.now()) return json({ error: "Demasiados intentos. Esperá 15 minutos." }, 429);
    if (await sha(f.sal + String(b.clave)) !== f.hash) { await fallar(env, f); return json({ error: "La contraseña no es correcta" }, 403); }
    return json({ codigo: await nuevoCodigo(env, yo) });
  }
  let codigo;
  const u = String(b?.usuario || ""), clave = String(b?.clave || "");
  if (!/^[a-z0-9._-]{3,30}$/.test(u) || !/^[0-9a-f]{64}$/.test(clave)) return json({ error: "Usuario: 3 a 30 letras o números, sin espacios" }, 400);
  const f = await env.DB.prepare("SELECT * FROM usuarios WHERE usuario = ?").bind(u).first();
  if (b.registrar) {   // registro con código del taller: todos comparten el mismo stock
    if (!env.CODIGO_ALTA || b.alta !== env.CODIGO_ALTA) return json({ error: "El código del taller no es correcto" }, 403);
    if (f) return json({ error: "Ese usuario ya existe. Probá con otro." }, 409);
    const sal = azar();
    await env.DB.prepare("INSERT INTO usuarios (usuario, sal, hash) VALUES (?,?,?)").bind(u, sal, await sha(sal + clave)).run();
    codigo = await nuevoCodigo(env, u);
  } else if (b.recuperar) {
    const mal = () => json({ error: "Usuario o código incorrecto" }, 401);
    if (!f) return mal();
    if (f.bloqueado > Date.now()) return json({ error: "Demasiados intentos. Esperá 15 minutos." }, 429);
    const c = String(b.codigo || "").toUpperCase().replace(/[^0-9A-F]/g, "");
    const r = await env.DB.prepare("SELECT hash FROM recuperacion WHERE usuario = ?").bind(u).first();
    if (!r || await sha(u + c) !== r.hash) { await fallar(env, f); return mal(); }
    const sal = azar();
    await env.DB.batch([
      env.DB.prepare("UPDATE usuarios SET sal = ?, hash = ?, fallos = 0, bloqueado = 0 WHERE usuario = ?").bind(sal, await sha(sal + clave), u),
      env.DB.prepare("DELETE FROM sesiones WHERE usuario = ?").bind(u)
    ]);
    codigo = await nuevoCodigo(env, u);   // el código usado deja de servir
  } else if (!f) {
    return json({ error: "Usuario o contraseña incorrectos" }, 401);
  } else {
    if (f.bloqueado > Date.now()) return json({ error: "Demasiados intentos. Esperá 15 minutos." }, 429);
    if (await sha(f.sal + clave) !== f.hash) {
      await fallar(env, f);
      return json({ error: "Usuario o contraseña incorrectos" }, 401);
    }
    await env.DB.prepare("UPDATE usuarios SET fallos = 0 WHERE usuario = ?").bind(u).run();
  }
  const token = azar();
  await env.DB.prepare("INSERT INTO sesiones (token, usuario, vence) VALUES (?,?,?)").bind(await sha(token), u, Date.now() + 30 * 86400000).run();
  return json({ token, codigo });
}
