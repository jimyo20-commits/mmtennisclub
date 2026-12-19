// 무명회 테니스 클럽 - 푸시 알림 API (Netlify Functions + Netlify Blobs, 외부 라이브러리 없음)
//  GET  /api/push                 앱 서버 공개키 (없으면 처음 한 번 자동 생성)
//  GET  /api/push?inbox=<해시>    푸시를 받은 기기가 보여 줄 알림 문구 가져가기
//  POST /api/push {a:"sub",mid,sub}      이 기기의 알림 켜기
//  POST /api/push {a:"unsub",mid,endpoint} 이 기기의 알림 끄기
//  POST /api/push {a:"live",ds,id} 현장 즉석 게임 알림
//  POST /api/push {a:"video",ids} 경기 영상 등록 알림 (선수별로 묶어서 한 번, 같은 영상은 한 번만)
//  POST /api/push {a:"reco",ds}    추천매치 확정 알림 (문구는 서버가 정하고, 확정된 데이터가 있을 때 한 번만 보냄)
// 푸시 신호만 보내고(내용 없음) 기기가 문구를 이 API에서 가져가는 방식이라 암호화 라이브러리가 필요 없어요.
import { getStore } from "@netlify/blobs";
import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const BET_W = ["도전 수락", "붙어보자", "콜"];
export const betWord = (ds, g) => {
  const key = [[...g.A].sort().join(), [...g.B].sort().join()].sort().join("|");
  const h = [...(ds + key)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  return BET_W[h % BET_W.length];
};
export const epHash = (ep) => createHash("sha256").update(String(ep)).digest("hex").slice(0, 32);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// ---- 서버 키(VAPID): 처음 한 번 만들어서 저장 --------------------------------
export async function getKeys(store) {
  let k = await store.get("push/vapid", { type: "json" });
  if (k && k.priv && k.pub) return k;
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const j = publicKey.export({ format: "jwk" });
  const pub = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")]));
  const mine = { pub, priv: privateKey.export({ format: "jwk" }) };
  await store.setJSON("push/vapid", mine, { onlyIfNew: true });
  k = await store.get("push/vapid", { type: "json" });
  return k || mine;
}

export function vapidAuth(keys, endpoint, subject) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const sig = sign("sha256", Buffer.from(head + "." + body), { key: createPrivateKey({ key: keys.priv, format: "jwk" }), dsaEncoding: "ieee-p1363" });
  return "vapid t=" + head + "." + body + _sig(sig) + ", k=" + keys.pub;
}
const _sig = (s) => "." + b64u(s);

// ---- 구독 목록 -----------------------------------------------------------
async function updateSubs(store, fn) {
  for (let i = 0; i < 8; i++) {
    const e = await store.getWithMetadata("push/subs", { type: "json", consistency: "strong" });
    const cur = e && isObj(e.data) ? e.data : {};
    const next = fn(structuredClone(cur));
    const r = e ? await store.setJSON("push/subs", next, { onlyIfMatch: e.etag }) : await store.setJSON("push/subs", next, { onlyIfNew: true });
    if (r && r.modified === false) { await new Promise((x) => setTimeout(x, 30 + Math.random() * 90)); continue; }
    return next;
  }
  return null;
}

async function sendTickle(keys, sub, subject, fetcher) {
  try {
    const res = await fetcher(sub.endpoint, {
      method: "POST",
      headers: { Authorization: vapidAuth(keys, sub.endpoint, subject), TTL: "3600", Urgency: "high", "Content-Length": "0" },
    });
    return res.status;
  } catch (_) { return 0; }
}

export async function handle(req, store, fetcher = fetch) {
  const url = new URL(req.url);
  const subject = url.origin.startsWith("https") ? url.origin : "https://mmtenniscl.netlify.app";

  if (req.method === "GET") {
    const ib = url.searchParams.get("inbox");
    if (ib) {
      if (!/^[0-9a-f]{32}$/.test(ib)) return json({ ok: false }, 400);
      const m = await store.get("push/inbox/" + ib, { type: "json" });
      return json({ ok: true, msg: m || null });
    }
    const k = await getKeys(store);
    return json({ ok: true, key: k.pub });
  }
  if (req.method !== "POST") return json({ ok: false }, 405);

  let b;
  try { b = await req.json(); } catch { return json({ ok: false, error: "bad json" }, 400); }
  const cur = await store.get("state", { type: "json" });
  const st = cur && cur.state ? cur.state : {};
  const members = Array.isArray(st.members) ? st.members : [];

  if (b.a === "sub") {
    const s = b.sub;
    if (!members.some((m) => m && m.id === b.mid)) return json({ ok: false, error: "member" }, 400);
    if (!s || typeof s.endpoint !== "string" || !/^https:\/\//.test(s.endpoint) || s.endpoint.length > 600) return json({ ok: false, error: "sub" }, 400);
    await updateSubs(store, (o) => {
      Object.keys(o).forEach((k) => { o[k] = (o[k] || []).filter((x) => x.endpoint !== s.endpoint); if (!o[k].length) delete o[k]; });
      o[b.mid] = [...(o[b.mid] || []), { endpoint: s.endpoint }].slice(-5);
      return o;
    });
    return json({ ok: true });
  }
  if (b.a === "unsub") {
    await updateSubs(store, (o) => {
      if (o[b.mid]) { o[b.mid] = o[b.mid].filter((x) => x.endpoint !== b.endpoint); if (!o[b.mid].length) delete o[b.mid]; }
      return o;
    });
    return json({ ok: true });
  }
  if (b.a === "video") {
    const ids = Array.isArray(b.ids) ? b.ids.filter((x) => typeof x === "string").slice(0, 30) : [];
    const ms = (Array.isArray(st.matches) ? st.matches : []).filter((g) => g && ids.includes(g.id) && typeof g.video === "string" && g.video);
    const tm = (g) => [g.t1 || [g.p1], g.t2 || [g.p2]].map((a) => a.filter(Boolean));
    if (!ms.length) return json({ ok: false, error: "not found" });
    const fresh = [];
    for (const g of ms) {
      const tag = "push/sent/video-" + g.id + "-" + createHash("sha256").update(g.video).digest("hex").slice(0, 12);
      const first = await store.setJSON(tag, { t: Date.now() }, { onlyIfNew: true });
      if (!(first && first.modified === false)) fresh.push(g);
    }
    if (!fresh.length) return json({ ok: true, sent: 0, dup: true });
    const per = {};
    for (const g of fresh) for (const mid of tm(g).flat()) per[mid] = (per[mid] || 0) + 1;
    const keys = await getKeys(store);
    const subs = (await store.get("push/subs", { type: "json" })) || {};
    let sent = 0;
    const dead = [];
    for (const mid of Object.keys(per)) {
      const m = members.find((x) => x && x.id === mid);
      if (!m || !subs[mid]) continue;
      const n = per[mid];
      const msg = { title: "🎬 경기 영상이 올라왔어요!", body: `${m.name}님이 뛴 경기 영상이 ${n > 1 ? n + "개 " : ""}올라왔어요. 앱의 '개인' 탭이나 홈에서 확인해 보세요`, t: Date.now() };
      for (const sub of subs[mid]) {
        await store.setJSON("push/inbox/" + epHash(sub.endpoint), msg);
        const code = await sendTickle(keys, sub, subject, fetcher);
        if (code >= 200 && code < 300) sent++;
        else if (code === 404 || code === 410) dead.push(sub.endpoint);
      }
    }
    if (dead.length) await updateSubs(store, (o) => { Object.keys(o).forEach((k) => { o[k] = o[k].filter((x) => !dead.includes(x.endpoint)); if (!o[k].length) delete o[k]; }); return o; });
    return json({ ok: true, sent });
  }
  if (b.a === "reco" || b.a === "live") {
    const ds = String(b.ds || "");
    let games, tag, label, title;
    if (b.a === "reco") {
      games = st.recoFix && st.recoFix[ds];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ds) || !st.recoOk || !st.recoOk[ds] || !Array.isArray(games) || !games.length) return json({ ok: false, error: "not confirmed" });
      tag = "push/sent/reco-" + ds + "-" + createHash("sha256").update(JSON.stringify(games.map((g) => [g.A, g.B]))).digest("hex").slice(0, 12);
      label = (n) => `오늘 추천 ${n}게임 도전장이 도착했어요! 🔥`;
      title = "🔥 도전장이 도착했어요!";
    } else {
      const lg = st.liveG && Array.isArray(st.liveG[ds]) ? st.liveG[ds].find((x) => x && x.id === String(b.id || "")) : null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ds) || !lg || !Array.isArray(lg.A) || !Array.isArray(lg.B)) return json({ ok: false, error: "not found" });
      games = [lg];
      tag = "push/sent/live-" + ds + "-" + lg.id;
      label = () => "방금 즉석 게임이 잡혔어요! ⚡";
      title = "⚡ 즉석 도전장이 도착했어요!";
    }
    const first = await store.setJSON(tag, { t: Date.now() }, { onlyIfNew: true });
    if (first && first.modified === false) return json({ ok: true, sent: 0, dup: true });
    const nm = (id) => { const m = members.find((x) => x && x.id === id) || (Array.isArray(st.guests) ? st.guests.find((x) => x && x.id === id) : null); return m ? m.name : "게스트"; };
    const keys = await getKeys(store);
    const subs = (await store.get("push/subs", { type: "json" })) || {};
    let sent = 0;
    const dead = [];
    for (let i = 0; i < games.length; i++) {
      const g = games[i];
      for (const mid of [...g.A, ...g.B]) {
        if (!subs[mid] || !members.some((m) => m && m.id === mid)) continue;
        const mine = g.A.includes(mid) ? g.A : g.B, other = mine === g.A ? g.B : g.A;
        const me = nm(mid), pt = mine.filter((x) => x !== mid).map(nm).join("·"), op = other.map(nm).join("·"), n = i + 1;
        const body = `${me}님, ${label(n)} ${pt}님과 한 팀으로 ${op} 팀에 맞서 보세요. 앱에서 '${betWord(ds, g)}!' 버튼을 눌러 주세요`;
        const msg = { title, body, t: Date.now() };
        for (const sub of subs[mid]) {
          await store.setJSON("push/inbox/" + epHash(sub.endpoint), msg);
          const code = await sendTickle(keys, sub, subject, fetcher);
          if (code >= 200 && code < 300) sent++;
          else if (code === 404 || code === 410) dead.push(sub.endpoint);
        }
      }
    }
    if (dead.length) await updateSubs(store, (o) => { Object.keys(o).forEach((k) => { o[k] = o[k].filter((x) => !dead.includes(x.endpoint)); if (!o[k].length) delete o[k]; }); return o; });
    return json({ ok: true, sent });
  }
  return json({ ok: false, error: "action" }, 400);
}

export default async (req) => handle(req, getStore({ name: "moomyung", consistency: "strong" }));
export const config = { path: "/api/push" };
