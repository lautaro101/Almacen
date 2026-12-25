import { sesion } from "./auth.js";
import { avisar } from "./push.js";
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const num = v => Number.isFinite(+v) ? +v : 0;
const txt = (v, n = 120) => String(v ?? "").slice(0, n);
const TABLAS = { p: ["piezas", ["codigo", "nombre", "ubicacion", "minimo"]], a: ["armados", ["nombre", "items"]], q: ["pedidos", ["datos"]], e: ["equipos", ["datos"]] };

export async function onRequest({ request, env, ctx }) {
  const usuario = await sesion(request, env);
  if (!usuario) return json({ error: "no_autorizado" }, 401);
  if (request.method !== "POST") return json({ error: "metodo" }, 405);
  let b; try { b = await request.json(); } catch { return json({ error: "json_invalido" }, 400); }
  const ops = Array.isArray(b?.ops) ? b.ops : [];
  if (ops.length > 40) return json({ error: "muy_grande" }, 413);
  const st = [];
  for (const { t, d } of ops) {
    if (!d?.id) return json({ error: "datos_invalidos" }, 400);
    if (t === "m") st.push(env.DB.prepare("INSERT OR IGNORE INTO movs (id,pieza,cant,tipo,nota,fecha,por) VALUES (?,?,?,?,?,?,?)")
      .bind(txt(d.id), txt(d.pieza), num(d.cant), txt(d.tipo), txt(d.nota), num(d.fecha), usuario));
    else if (TABLAS[t]) {
      const [tabla, campos] = TABLAS[t], cols = ["id", ...campos, "activo", "actualizado"];
      st.push(env.DB.prepare(`INSERT INTO ${tabla} (${cols}) VALUES (${cols.map(() => "?")}) ON CONFLICT(id) DO UPDATE SET ${cols.slice(1).map(c => c + "=excluded." + c)} WHERE excluded.actualizado > ${tabla}.actualizado`)
        .bind(txt(d.id), ...campos.map(c => c === "minimo" ? num(d[c]) : txt(d[c], c === "items" || c === "datos" ? 8000 : 120)), d.activo ? 1 : 0, num(d.actualizado)));
    }
  }
  // avisa a los demás solo si el pedido no existía
  const nuevos = [];
  const enLista = async (sql, ids) => ids.length ? (await env.DB.prepare(sql + " (" + ids.map(() => "?") + ")").bind(...ids).all()).results : [];
  const qs = ops.filter(o => o.t === "q" && o.d.activo);
  const ya = new Set((await enLista("SELECT id FROM pedidos WHERE id IN", qs.map(o => txt(o.d.id)))).map(x => x.id));
  for (const o of qs) if (!ya.has(txt(o.d.id))) nuevos.push(o.d);
  // para saber qué piezas pasan a estar por acabarse con estos movimientos
  const tocadas = [...new Set(ops.filter(o => o.t === "m").map(o => txt(o.d.pieza)))];
  const ver = () => enLista("SELECT id, codigo, nombre, stock, minimo FROM piezas WHERE activo = 1 AND id IN", tocadas);
  const antes = new Map((await ver()).map(x => [x.id, x]));
  if (st.length) await env.DB.batch(st);
  const bajas = [];
  for (const p of await ver()) {
    const a = antes.get(p.id);
    if (p && p.stock <= p.minimo && a && a.stock > a.minimo) bajas.push(`${p.nombre} (${p.codigo}): quedan ${+p.stock.toFixed(3)}`);
  }
  const avisos = [];
  // el que hizo el cambio también recibe el aviso de stock, pero no el de su propio pedido
  if (bajas.length) avisos.push(["Se está acabando: " + bajas.join(", "), "", "rep"]);
  if (nuevos.length) {
    let cliente = ""; try { cliente = JSON.parse(nuevos[0].datos).cliente; } catch {}
    avisos.push([nuevos.length === 1 ? `Nuevo pedido de ${cliente || "sin cliente"} (cargó ${usuario})` : `${usuario} cargó pedidos nuevos`, usuario, "pedidos"]);
  }
  if (avisos.length) ctx?.waitUntil((async () => { for (const x of avisos) await avisar(env, ...x); })().catch(x => console.log(x.message)));
  const [p, a, m, q, e] = await env.DB.batch(["SELECT * FROM piezas", "SELECT * FROM armados", "SELECT * FROM movs ORDER BY fecha DESC" + (b.todo ? "" : " LIMIT 200"), "SELECT * FROM pedidos", "SELECT * FROM equipos"].map(q => env.DB.prepare(q)));
  return json({ piezas: p.results, armados: a.results, movs: m.results, pedidos: q.results, equipos: e.results });
}
