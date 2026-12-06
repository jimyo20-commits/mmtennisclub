const CACHE="moomyung-v4"; // 이미지가 바뀌면 이 숫자를 올려요(이미지는 저장해 둔 걸 먼저 써서 데이터를 아껴요)
const ASSETS=["./","manifest.json","icons/icon-192.png","icons/icon-512.png","icons/icon-maskable-512.png","icons/apple-touch-icon.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).catch(()=>{}));self.skipWaiting()});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
// 네트워크 우선, 실패(오프라인) 시 캐시 사용 (공유 데이터 API는 캐시하지 않음)
self.addEventListener("fetch",e=>{
  const r=e.request,u=new URL(r.url);
  if(r.method!=="GET"||u.origin!==location.origin||u.pathname.startsWith("/api/"))return;
  if(/\.(jpg|jpeg|png|webp|gif|svg|ico)$/i.test(u.pathname)){
    e.respondWith(caches.match(r).then(m=>m||fetch(r).then(res=>{if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(r,copy)).catch(()=>{})}return res})));return}
  e.respondWith(fetch(r).then(res=>{const copy=res.clone();caches.open(CACHE).then(c=>c.put(r,copy)).catch(()=>{});return res}).catch(()=>caches.match(r).then(m=>m||caches.match("./"))));
});

// 푸시 알림: 서버가 신호만 보내면 이 기기의 알림 문구를 /api/push에서 가져와 보여줘요
self.addEventListener("push",e=>{e.waitUntil((async()=>{
  let msg={title:"🎾 무명회",body:"새 소식이 있어요. 앱을 열어 확인해 주세요."};
  try{const sb=await self.registration.pushManager.getSubscription();if(sb){
    const h=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(sb.endpoint)),hex=[...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,"0")).join("").slice(0,32);
    const j=await fetch("/api/push?inbox="+hex,{cache:"no-store"}).then(r=>r.json());if(j&&j.msg&&j.msg.body)msg=j.msg}}catch(_){}
  await self.registration.showNotification(msg.title,{body:msg.body,icon:"icons/icon-192.png",badge:"icons/icon-192.png",tag:"mm-reco",renotify:true,data:{url:"./"}})})())});
self.addEventListener("notificationclick",e=>{e.notification.close();e.waitUntil((async()=>{
  const L=await clients.matchAll({type:"window",includeUncontrolled:true});
  for(const c of L){if("focus" in c){await c.focus();return}}
  if(clients.openWindow)await clients.openWindow("./")})())});
