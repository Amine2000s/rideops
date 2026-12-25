import fs from 'fs';
const out = process.argv[2];

// ---------- palette ----------
const C = { node:'#3c873a', py:'#3776ab', pg:'#336791', rd:'#d82c20', k8s:'#326ce5', az:'#0078d4',
  gray:'#5c6670', ink:'#444444', orange:'#e8590c', purple:'#6f42c1', green:'#2f9e44', red:'#c92a2a' };

const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
function text(x,y,t,o={}) {
  const fam = o.mono ? 'Cascadia Mono, Consolas, monospace' : 'Segoe UI, Arial, sans-serif';
  const halo = o.halo ? ' style="paint-order:stroke;stroke:#fff;stroke-width:4px;stroke-linejoin:round"' : '';
  return `<text x="${x}" y="${y}" font-family="${fam}" font-size="${o.size||11.5}" font-weight="${o.weight||400}" fill="${o.fill||'#222'}" text-anchor="${o.anchor||'start'}"${o.italic?' font-style="italic"':''}${halo}>${esc(t)}</text>`;
}
function box(x,y,w,h,o={}) {
  const c = o.stroke || C.gray;
  let s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${o.fill||'#fff'}" stroke="${c}" stroke-width="1.6"${o.dash?' stroke-dasharray="5 4"':''}/>`;
  if (o.title) {
    s += `<path d="M${x} ${y+24} V${y+7} Q${x} ${y} ${x+7} ${y} H${x+w-7} Q${x+w} ${y} ${x+w} ${y+7} V${y+24} Z" fill="${c}"/>`;
    s += text(x+w/2, y+17, o.title, {anchor:'middle', fill:'#fff', weight:700, size:o.tsize||13});
  }
  let ly = y + (o.title ? 42 : 18);
  for (const l of o.lines||[]) {
    const L = typeof l === 'string' ? {t:l} : l;
    s += text(o.center ? x+w/2 : x+10, ly, L.t, {anchor:o.center?'middle':'start', size:L.size||11.5, weight:L.b?700:400, fill:L.c||'#222', mono:L.m, italic:L.i});
    ly += L.gap || 15;
  }
  return s;
}
function group(x,y,w,h,label,c,o={}) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${o.fill||'none'}" stroke="${c}" stroke-width="1.6" stroke-dasharray="${o.solid?'0':'7 5'}"/>`
    + text(x+12, y+18, label, {fill:c, weight:700, size:o.size||12.5});
}
function arrow(pts,o={}) {
  const c = o.c || C.ink, id = 'm-' + c.slice(1);
  let s = `<polyline points="${pts.map(p=>p.join(',')).join(' ')}" fill="none" stroke="${c}" stroke-width="${o.w||1.7}"${o.dash?' stroke-dasharray="5 4"':''} marker-end="url(#${id})"${o.both?` marker-start="url(#${id})"`:''}/>`;
  if (o.label) {
    const ls = Array.isArray(o.label) ? o.label : [o.label];
    const [lx,ly] = o.at || [(pts[0][0]+pts[1][0])/2, (pts[0][1]+pts[1][1])/2 - 6];
    ls.forEach((l,i) => s += text(lx, ly + i*13, l, {anchor:o.anchor||'middle', size:o.size||11, fill:o.lc||c, weight:600, halo:true}));
  }
  return s;
}
const svg = (h, body) => `<svg viewBox="0 0 1000 ${h}" width="100%" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
const defs = `<svg width="0" height="0" style="position:absolute"><defs>${Object.values(C).map(c =>
  `<marker id="m-${c.slice(1)}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`).join('')}</defs></svg>`;

// ---------- D1: application architecture ----------
const d1 = svg(600, [
  box(20,95,140,70,{title:'Rider',stroke:C.gray,lines:['mobile app','(here: curl)'],center:true}),
  box(20,455,140,70,{title:'Driver',stroke:C.gray,lines:['GPS ping every few s','(here: curl)'],center:true}),
  box(220,50,220,165,{title:'rides-api',stroke:C.node,lines:[
    {t:'TypeScript 5.6 · Node.js 22.11',b:1},'image node:22.11.0-alpine','node:http · pg 8.13 · redis 4.7',
    {t:'POST /rides',m:1,size:11},{t:'GET /rides · GET /rides/:id',m:1,size:11},{t:'GET /health      :3000',m:1,size:11}]}),
  box(220,405,220,165,{title:'driver-location',stroke:C.py,lines:[
    {t:'Python 3.12.8 · FastAPI 0.115',b:1},'uvicorn 0.34 · pydantic 2.10','redis-py 5.2 · python:3.12.8-slim',
    {t:'POST /locations',m:1,size:11},{t:'GET /locations[/:id]',m:1,size:11},{t:'GET /health      :8000',m:1,size:11}]}),
  box(540,40,180,180,{title:'PostgreSQL 16',stroke:C.pg,lines:[
    'postgres:16-alpine',{t:'table rides',b:1},{t:'id uuid · rider_id',m:1,size:10.5},{t:'pickup / dropoff',m:1,size:10.5},
    {t:'status · driver_id',m:1,size:10.5},{t:'created_at',m:1,size:10.5},{t:'assigned_at',m:1,size:10.5},{t:'= the permanent record',i:1}]}),
  box(540,280,180,280,{title:'Redis 7.4',stroke:C.rd,lines:[
    'redis:7.4-alpine','',{t:'rides:queue',m:1,b:1},'  LIST = FIFO queue','',{t:'drivers:geo',m:1,b:1},'  GEO set = free drivers','',
    {t:'driver:<id>',m:1,b:1},'  HASH lat, lng, at','',{t:'no persistence',i:1},{t:'(by design)',i:1}]}),
  box(830,195,155,185,{title:'dispatch',stroke:C.py,lines:[
    {t:'Python 3.12.8',b:1},'background worker','redis-py 5.2','psycopg 3.2','no port, no HTTP','loop: take ride →','nearest free driver','within 10 km']}),
  arrow([[160,130],[220,130]],{label:'HTTP',c:C.gray}),
  arrow([[160,490],[220,490]],{label:'HTTP',c:C.gray}),
  arrow([[440,95],[540,95]],{label:'① INSERT',c:C.pg}),
  arrow([[440,185],[490,185],[490,330],[540,330]],{label:['② LPUSH','rides:queue'],at:[490,250],c:C.rd}),
  arrow([[440,500],[540,500]],{label:['GEOADD','+ HSET'],at:[490,478],c:C.rd}),
  arrow([[720,305],[830,305]],{label:'③ BRPOP',c:C.rd}),
  arrow([[830,345],[720,345]],{label:'④ GEOSEARCH',c:C.rd}),
  text(775,362,'+ ZREM driver',{anchor:'middle',size:11,fill:C.rd,weight:600}),
  arrow([[905,195],[905,120],[720,120]],{label:'⑤ UPDATE → assigned',at:[812,112],c:C.pg}),
  text(500,592,'Built and tested in K0: a ride is matched about 10 ms after the LPUSH. All images are multi-stage, non-root (uid 1000) and ~50 MB.',{anchor:'middle',size:11.5,fill:C.gray,italic:1}),
].join(''));

// ---------- D2: one ride, sequence ----------
const cols = [['Rider',70,C.gray],['rides-api',210,C.node],['Postgres',360,C.pg],['Redis',510,C.rd],['dispatch',660,C.py],['driver-location',810,C.py],['Driver',935,C.gray]];
const X = Object.fromEntries(cols.map(c=>[c[0],c[1]]));
const msgs = [
  ['Driver','driver-location','POST /locations  d1 (lat, lng)'],
  ['driver-location','Redis','GEOADD drivers:geo d1  +  HSET driver:d1'],
  ['Rider','rides-api','POST /rides {pickup}'],
  ['rides-api','Postgres','INSERT status=requested'],
  ['rides-api','Redis','LPUSH rides:queue {id, pickup}'],
  ['rides-api','Rider','201 {id, requested}',1],
  ['dispatch','Redis','BRPOP rides:queue (was blocking)'],
  ['Redis','dispatch','{id, pickup}',1],
  ['dispatch','Redis','GEOSEARCH ≤10 km, nearest 1'],
  ['Redis','dispatch','d1 at 0.07 km',1],
  ['dispatch','Redis','ZREM drivers:geo d1'],
  ['dispatch','Postgres','UPDATE status=assigned, driver_id=d1'],
  ['Rider','rides-api','GET /rides/:id'],
  ['rides-api','Postgres','SELECT'],
  ['rides-api','Rider','{status: assigned, driver d1}',1],
];
let d2b = '';
for (const [n,x,c] of cols) {
  d2b += `<line x1="${x}" y1="56" x2="${x}" y2="585" stroke="${c}" stroke-width="1.2" stroke-dasharray="4 4"/>`;
  d2b += box(x-62,18,124,36,{stroke:c,fill:'#fff',lines:[{t:n,b:1,c}],center:true});
}
d2b += `<rect x="20" y="78" width="960" height="66" fill="#f3f7fd" rx="6"/>` + text(26,92,'driver sends position',{size:10.5,fill:C.gray,italic:1});
d2b += `<rect x="20" y="146" width="960" height="132" fill="#f4faf4" rx="6"/>` + text(26,160,'rider requests a ride',{size:10.5,fill:C.gray,italic:1});
d2b += `<rect x="20" y="280" width="960" height="198" fill="#fdf5f4" rx="6"/>` + text(26,294,'dispatch matches (≈10 ms)',{size:10.5,fill:C.gray,italic:1});
d2b += `<rect x="20" y="480" width="960" height="100" fill="#f6f6f6" rx="6"/>` + text(26,494,'rider checks the ride',{size:10.5,fill:C.gray,italic:1});
msgs.forEach(([f,t,l,ret],i) => {
  const y = 110 + i*33 + (i>=2?6:0) + (i>=6?6:0) + (i>=12?6:0);
  const c = cols.find(k=>k[0]===(ret?t:f))[2];
  d2b += arrow([[X[f]+(X[t]>X[f]?4:-4),y],[X[t]+(X[t]>X[f]?-4:4),y]],{label:`${i+1}. ${l}`,c:ret?C.gray:C.ink,dash:!!ret,size:10.5});
});
const d2 = svg(600, d2b);

// ---------- D3: K0 docker compose ----------
const d3 = svg(600, [
  group(10,10,980,580,'Windows 11 laptop · Hyper-V',C.gray,{solid:1,fill:'#fafafa'}),
  group(35,40,930,535,'VM k8s-dev · 10.10.0.69 · Ubuntu · Docker Engine + Compose v2 · compose.yaml',C.k8s,{fill:'#fff'}),
  box(60,75,300,80,{title:'docker-proxy (published ports)',stroke:C.orange,lines:[{t:'host :3000  →  rides-api:3000',m:1,size:11},{t:'host :8000  →  driver-location:8000',m:1,size:11}]}),
  text(380,105,'← curl from k8s-dev / the LabSwitch network',{size:11,fill:C.gray,italic:1}),
  text(380,122,'   postgres and redis are NOT published: only reachable inside the network',{size:11,fill:C.gray,italic:1}),
  group(60,180,880,270,'bridge network rideops_default',C.purple,{fill:'#faf8ff'}),
  box(80,220,150,115,{title:'rides-api',stroke:C.node,lines:['172.18.0.5 :3000','image rideops/','rides-api:dev','→ postgres, redis']}),
  box(250,220,150,115,{title:'dispatch',stroke:C.py,lines:['no port','python worker','→ redis, postgres']}),
  box(420,220,150,115,{title:'driver-location',stroke:C.py,lines:[':8000','FastAPI','→ redis']}),
  box(600,220,150,115,{title:'postgres',stroke:C.pg,lines:['172.18.0.2 :5432','postgres:16-alpine','healthcheck:','pg_isready']}),
  box(770,220,150,115,{title:'redis',stroke:C.rd,lines:['172.18.0.3 :6379','redis:7.4-alpine','healthcheck:','redis-cli ping']}),
  arrow([[150,155],[155,220]],{c:C.orange}),
  arrow([[330,155],[495,220]],{c:C.orange}),
  text(80,350,'Docker DNS 127.0.0.11 inside the network turns service names (postgres, redis…) into container IPs.',{size:11.5,fill:C.purple,weight:600}),
  text(80,368,'Start order: depends_on → postgres and redis "healthy" → rides-api → dispatch.   restart: unless-stopped on the 3 app services.',{size:11.5}),
  text(80,386,'Services find each other by name: DATABASE_URL=postgres://rideops:…@postgres:5432/rides · REDIS_URL=redis://redis:6379',{size:11.5,mono:0}),
  text(80,410,'One VM only: if k8s-dev dies, everything stops → this is what Kubernetes fixes (K1+).',{size:11.5,fill:C.red,weight:600}),
  box(560,480,190,75,{title:'volume rideops_pgdata',stroke:C.pg,tsize:12,lines:['→ /var/lib/postgresql/data','survives compose down ✅']}),
  box(770,480,190,75,{title:'anonymous volume',stroke:C.rd,tsize:12,lines:['→ /data (from the image)','new one on recreate ❌']}),
  arrow([[675,335],[660,480]],{c:C.pg,dash:1}),
  arrow([[845,335],[860,480]],{c:C.rd,dash:1}),
  text(60,500,'docker compose up -d       # start all 5, detached',{size:11,mono:1}),
  text(60,518,'docker compose ps / logs -f # check',{size:11,mono:1}),
  text(60,536,'docker compose down        # remove, keep volumes',{size:11,mono:1}),
].join(''));

// ---------- D4: lab infrastructure (K1) ----------
const vmline = (x,w) => `<line x1="${x+w/2}" y1="118" x2="${x+w/2}" y2="165" stroke="${C.gray}" stroke-width="2"/>`;
const d4 = svg(600, [
  group(10,10,980,580,'Windows 11 Pro laptop · 16 GB RAM · Hyper-V · VMs cloned from ubuntu-base.vhdx by new-labvm.ps1',C.gray,{solid:1,fill:'#fafafa'}),
  `<rect x="30" y="100" width="940" height="18" rx="4" fill="${C.gray}"/>`, text(500,113,'Hyper-V virtual switch "LabSwitch" · 10.10.0.0/24',{anchor:'middle',fill:'#fff',weight:700,size:12}),
  text(30,80,'K1 = the "engine room": everything AKS hides is visible here',{size:12,fill:C.k8s,weight:700}),
  vmline(30,160), vmline(205,240), vmline(460,160), vmline(635,160), vmline(810,160),
  box(30,165,160,175,{title:'k8s-dev .69',stroke:C.gray,lines:['your workstation','Docker + Compose','kubectl','~/.kube/config','builds the images',{t:'exists ✅',c:C.green,b:1}]}),
  box(205,165,240,400,{title:'k8s-cp .60 · control plane',stroke:C.k8s,lines:['2 vCPU · 1–2 GB RAM',{t:'k3s server (one binary):',b:1}]}),
  box(220,228,210,28,{stroke:C.k8s,lines:[{t:'kube-apiserver  :6443',b:1}],center:1}),
  box(220,262,210,28,{stroke:C.k8s,lines:['kube-scheduler'],center:1}),
  box(220,296,210,28,{stroke:C.k8s,lines:['kube-controller-manager'],center:1}),
  box(220,330,210,28,{stroke:C.k8s,lines:['datastore: SQLite (via kine)'],center:1}),
  box(220,364,210,28,{stroke:C.k8s,lines:['kubelet + containerd'],center:1}),
  text(220,410,'kube-system add-ons (bundled):',{size:11.5,weight:700}),
  ...['CoreDNS (cluster DNS)','Traefik (ingress controller)','ServiceLB (LoadBalancer)','local-path (storage)','metrics-server'].map((t,i)=>text(226,428+i*16,'• '+t,{size:11.5})),
  text(220,550,'K1 – next',{size:11.5,fill:C.orange,weight:700}),
  ...[[460,'k8s-w1 .61'],[635,'k8s-w2 .62']].map(([x,t]) => box(x,165,160,300,{title:t+' · worker',tsize:12,stroke:C.k8s,lines:['2 vCPU · 0.75–2 GB',{t:'k3s agent:',b:1},'• kubelet (node agent)','• containerd (runtime)','• kube-proxy (Service IPs)','• flannel (CNI, pod IPs)','','runs your pods:',{t:'[pod] [pod] [pod]',m:1,c:C.k8s},'','',{t:'K1 – next',c:C.orange,b:1}]})),
  box(810,165,160,175,{title:'k8s-db .65',stroke:C.pg,lines:['PostgreSQL 16','on a plain VM','outside the cluster','(like a managed DB)',{t:'K3 – later',c:C.orange,b:1}]}),
  arrow([[190,245],[220,245]],{c:C.k8s}), text(30,370,'kubectl → API server :6443 (HTTPS)',{size:11,fill:C.k8s,weight:600}),
  arrow([[460,243],[430,243]],{c:C.k8s}),
  arrow([[635,215],[620,215],[620,480],[445,480]],{c:C.k8s}),
  text(475,500,'every kubelet talks ONLY to the API server :6443',{size:11.5,fill:C.k8s,weight:600}),
  text(475,516,'(nodes join with the token from k8s-cp)',{size:11.5,fill:C.k8s}),
  text(475,545,'pods get IPs 10.42.x.x · Services 10.43.x.x',{size:11.5,fill:C.gray}),
].join(''));

// ---------- D5: RideOps inside the cluster (K2–K6) ----------
const d5 = svg(650, ['<g transform="translate(0,30)">',
  box(15,40,150,80,{title:'User / curl',stroke:C.gray,lines:['https://','api.rideops.lab'],center:1}),
  box(15,170,150,120,{title:'Traefik',stroke:C.k8s,lines:['Ingress (K4)','TLS by','cert-manager','/rides → rides-api','/locations → d-loc']}),
  arrow([[90,120],[90,170]],{c:C.gray,label:'HTTPS',at:[118,150]}),
  group(190,15,560,365,'namespace rideops',C.k8s,{fill:'#f5f8ff'}),
  box(210,45,165,95,{title:'rides-api',stroke:C.node,lines:['Deployment, 2+ pods','Service :3000','HPA on CPU (K5)']}),
  box(210,165,165,95,{title:'driver-location',stroke:C.py,lines:['Deployment','Service :8000','probes /health']}),
  box(400,45,165,95,{title:'dispatch',stroke:C.py,lines:['Deployment, no Service','KEDA: scale on','rides:queue length']}),
  box(400,165,165,95,{title:'redis',stroke:C.rd,lines:['Redis 7.4, in cluster','Service :6379','no persistence']}),
  box(590,45,145,95,{title:'config',stroke:C.gray,lines:['ConfigMap (URLs,','radius)','Secret (DB password)']}),
  box(590,165,145,95,{title:'safety',stroke:C.gray,lines:['requests / limits','NetworkPolicy','PodDisruptionBudget']}),
  text(210,290,'Pods spread over k8s-w1 / k8s-w2 by the scheduler; rolling updates on new images.',{size:11.5}),
  text(210,308,'(K2 = first Deployment + Service · K3 = config, probes, data · K4 = Ingress, TLS)',{size:11.5,fill:C.gray}),
  arrow([[165,210],[210,95]],{c:C.k8s}), arrow([[165,230],[210,215]],{c:C.k8s}),
  arrow([[375,95],[400,190]],{c:C.rd}), arrow([[482,140],[482,165]],{c:C.rd,both:1}), arrow([[375,215],[400,215]],{c:C.rd}),
  box(790,40,195,115,{title:'PostgreSQL 16',stroke:C.pg,lines:['VM k8s-db .65 (K3)','outside the cluster','reached via a Service','without selector / its IP']}),
  arrow([[565,70],[590,30],[770,30],[790,60]],{c:C.pg,label:'dispatch: UPDATE',at:[680,24]}),
  arrow([[340,45],[340,0],[820,0],[820,40]],{c:C.pg,label:'rides-api: INSERT / SELECT',at:[580,-4]}),
  box(790,200,195,140,{title:'GitHub',stroke:C.ink,lines:['repo rideops:','services/ (code)','k8s/ (YAML manifests)','','GHCR: container images',{t:'ghcr.io/…/rides-api:<sha>',m:1,size:10}]}),
  group(190,400,370,205,'namespace monitoring (K5)',C.orange,{fill:'#fff8f2'}),
  box(205,430,165,70,{title:'VictoriaMetrics',stroke:C.orange,tsize:12,lines:['metrics (Prometheus','compatible), vmagent']}),
  box(380,430,165,70,{title:'VictoriaLogs',stroke:C.orange,tsize:12,lines:['logs, collector','as a DaemonSet']}),
  box(205,515,340,75,{title:'Grafana',stroke:C.orange,lines:['dashboards + alerts · one SLO (e.g. 99% of rides','matched < 1 s) · k6 load tests']}),
  group(580,400,405,205,'namespace argocd (K6)',C.purple,{fill:'#faf8ff'}),
  box(600,430,365,90,{title:'Argo CD',stroke:C.purple,lines:['watches k8s/ in the GitHub repo','applies every change to the cluster (GitOps)','= nobody runs kubectl apply by hand']}),
  arrow([[880,340],[880,430]],{c:C.purple,label:'pull Git',at:[920,390]}),
  arrow([[700,430],[700,380]],{c:C.purple,label:'sync',at:[728,405]}),
  arrow([[300,400],[300,380]],{c:C.orange,dash:1}), text(310,395,'scrape metrics + logs',{size:10.5,fill:C.orange,weight:600}),
  text(600,545,'nodes pull images from GHCR',{size:11.5,fill:C.gray}),
  text(600,563,'(Docker images built in K0, now built by CI)',{size:11.5,fill:C.gray}),
'</g>'].join(''));

// ---------- D6: CI/CD ----------
const d6 = svg(470, [
  box(15,50,160,95,{title:'You',stroke:C.gray,lines:['change code','git commit','git push'],center:1}),
  box(215,50,170,95,{title:'GitHub repo',stroke:C.ink,lines:['rideops (private)','services/ + k8s/'],center:1}),
  box(425,30,260,135,{title:'GitHub Actions (CI)',stroke:C.ink,lines:['1. tests / type check (tsc, pytest)','2. docker build (multi-stage)','3. tag image :<git-sha>','4. push to the registry','5. bump the tag in k8s/*.yaml']}),
  box(725,50,260,95,{title:'GHCR (registry)',stroke:C.ink,lines:[{t:'ghcr.io/<you>/rides-api:<sha>',m:1,size:10.5},{t:'…/dispatch:<sha>',m:1,size:10.5},{t:'…/driver-location:<sha>',m:1,size:10.5}]}),
  arrow([[175,97],[215,97]]), arrow([[385,97],[425,97]],{label:'trigger',at:[405,88]}), arrow([[685,97],[725,97]],{label:'push',at:[705,88]}),
  arrow([[555,165],[555,215],[300,215],[300,145]],{label:'commit new tag (5)',at:[430,208]}),
  box(215,260,330,110,{title:'Argo CD (inside the cluster, K6)',stroke:C.purple,lines:['sees the new tag in k8s/','applies it = rolling update','drift? puts the cluster back to Git']}),
  arrow([[300,215],[300,260]],{c:C.purple,label:'pull',at:[325,243]}),
  box(600,260,385,110,{title:'Cluster (k3s now, AKS in K7)',stroke:C.k8s,lines:['new ReplicaSet with the new image','kubelets pull the image from the registry','old pods removed once new ones are Ready']}),
  arrow([[545,315],[600,315]],{c:C.purple,label:'sync',at:[572,306]}),
  arrow([[855,260],[855,145]],{c:C.k8s,dash:1,label:'image pull',at:[900,205]}),
  text(15,410,'Why pull-based (Argo CD) and not "CI runs kubectl apply": CI needs no cluster password, Git = the single source of truth,',{size:11.5}),
  text(15,428,'and it also works in the Azure sandbox, where GitHub → Azure login (OIDC) is blocked.',{size:11.5}),
  text(15,452,'K7 on Azure: same flow; registry = ACR (admin user → imagePullSecret) or GHCR.',{size:11.5,fill:C.az,weight:600}),
].join(''));

// ---------- D7: Azure K7 ----------
const d7 = svg(620, [
  box(15,60,175,120,{title:'Terraform (K7)',stroke:C.purple,lines:['az login (sandbox user)','local state','terraform apply → ~15 min','rebuilt every session','(sandbox wiped after 4 h)']}),
  box(15,230,175,80,{title:'Users / curl',stroke:C.gray,lines:['https://<public IP>'],center:1}),
  group(215,15,770,590,'Pluralsight Azure sandbox · given resource group · Germany West Central',C.az,{fill:'#f5faff'}),
  arrow([[190,120],[215,120]],{c:C.purple,label:'creates',at:[202,110]}),
  group(235,45,520,460,'VNet (Terraform) · subnet for AKS nodes',C.az,{fill:'#fff'}),
  box(255,75,480,55,{stroke:C.az,dash:1,lines:[{t:'AKS control plane: managed by Microsoft, hidden (API server, etcd, scheduler)',b:1,c:C.az},'you get: an API server URL + kubeconfig (az aks get-credentials)']}),
  group(255,145,480,270,'AKS node pool: 2–3 × Standard_B2s (2 vCPU / 4 GB) or D2s_v5',C.k8s,{fill:'#f5f8ff'}),
  ...[['rides-api',C.node],['driver-location',C.py],['dispatch',C.py],['redis (in cluster)',C.rd],['ingress controller',C.k8s],['Argo CD',C.purple],['VictoriaMetrics',C.orange],['Grafana',C.orange]]
     .map(([t,c],i) => box(270+(i%4)*115,175+Math.floor(i/4)*60,105,45,{stroke:c,lines:[{t,b:1,c,size:11}],center:1})),
  text(270,315,'Same YAML as on k3s. Different underneath:',{size:11.5,weight:700}),
  text(270,333,'• Azure CNI (pod networking) · Azure Disk CSI (PVCs)',{size:11.5}),
  text(270,351,'• Service type LoadBalancer → an Azure Load Balancer',{size:11.5}),
  text(270,369,'• node VMs live in a hidden "node resource group"',{size:11.5}),
  text(270,397,'Redis + monitoring stay in the cluster (sandbox limits)',{size:11.5,fill:C.gray,italic:1}),
  box(255,430,230,60,{title:'Azure Load Balancer',stroke:C.az,tsize:12,lines:['public IP → ingress']}),
  box(505,430,230,60,{title:'NAT gateway',stroke:C.az,tsize:12,lines:['outbound traffic of the nodes']}),
  arrow([[190,270],[230,270],[230,470],[255,470]],{c:C.gray}),
  arrow([[370,430],[370,405]],{c:C.az}),
  box(775,60,195,110,{title:'ACR',stroke:C.az,lines:['Azure Container Registry','admin user →','imagePullSecret','(AcrPull role blocked)']}),
  arrow([[775,130],[735,200]],{c:C.az,dash:1,label:'image pull',at:[790,195]}),
  box(775,230,195,130,{title:'PostgreSQL Flexible',stroke:C.pg,lines:['Server, Standard_B1ms','managed: backups,','patches, failover','Private Link or public','+ firewall (test in K7)']}),
  arrow([[735,300],[775,300]],{c:C.pg}),
  box(775,390,195,195,{title:'Not in the sandbox',stroke:C.red,fill:'#fff5f5',lines:['✗ Azure Cache for Redis','✗ managed identities','✗ Workload Identity','✗ role assignments','✗ Entra ID / GitHub OIDC','✗ Cost Management','→ learn these from the docs','or an Azure free account']}),
  text(235,530,'Azure ↔ lab:  AKS ↔ k3s · ACR ↔ GHCR · Flexible Server ↔ Postgres on k8s-db · Azure LB ↔ ServiceLB',{size:11.5,fill:C.az,weight:600}),
  text(235,550,'App Service → AKS: plan → node pool · app settings → ConfigMap/Secret · health check → probes',{size:11.5,fill:C.gray}),
  text(235,568,'scale-out → HPA/KEDA · slots → rolling updates · domain + TLS → Ingress + cert-manager',{size:11.5,fill:C.gray}),
].join(''));

// ---------- page assembly ----------
const page = (title, sub, diagram, notes) => `<section class="page"><h2>${title}</h2><p class="sub">${sub}</p>${diagram}${notes?`<div class="notes">${notes}</div>`:''}</section>`;

const stack = [
 ['App','rides-api','TypeScript 5.6, Node.js 22.11, node:http, pg 8.13, redis 4.7','K0 ✅'],
 ['App','dispatch','Python 3.12.8, redis-py 5.2, psycopg 3.2','K0 ✅'],
 ['App','driver-location','Python 3.12.8, FastAPI 0.115, uvicorn 0.34, pydantic 2.10','K0 ✅'],
 ['Data','Postgres','PostgreSQL 16 (Compose) → VM k8s-db (K3) → Azure Flexible Server B1ms (K7)','K0 ✅ / K3 / K7'],
 ['Data','Redis','Redis 7.4: LIST queue, GEO set, hashes; no persistence','K0 ✅'],
 ['Containers','Docker','Multi-stage builds, non-root uid 1000, Compose v2, mirror.gcr.io','K0 ✅'],
 ['Lab','Hyper-V','Windows 11, LabSwitch 10.10.0.0/24, Ubuntu golden image, new-labvm.ps1','✅'],
 ['Cluster','k3s','k3s server + 2 agents, containerd, flannel, CoreDNS, Traefik, ServiceLB, local-path','K1'],
 ['Deploy','Kubernetes objects','Deployment, Service, ConfigMap, Secret, probes, requests/limits','K2–K3'],
 ['Traffic','Ingress','Traefik, cert-manager (TLS), NetworkPolicy','K4'],
 ['Observability','Victoria stack','VictoriaMetrics, VictoriaLogs, Grafana, HPA, KEDA, k6, one SLO','K5'],
 ['CI/CD','GitOps','GitHub Actions, GHCR, Argo CD','K6'],
 ['Cloud','Azure','Terraform, AKS, ACR, PostgreSQL Flexible Server, VNet, NAT, Load Balancer (Pluralsight sandbox)','K7'],
 ['Ops','Game day','Break things on purpose, fix them, write a postmortem','K8'],
];
const cover = `<section class="page cover">
<h1>RideOps: architecture and technology</h1>
<p class="lead">A small ride-hailing backend (3 services + Postgres + Redis), run the way a platform team would run it.
The app is deliberately small; <b>the platform around it is the project</b>: containers → Kubernetes → GitOps → monitoring → Terraform on Azure.</p>
<div class="road">${['K0 Containers ✅','K1 Cluster (next)','K2 First deploy','K3 App + data','K4 Ingress + TLS','K5 Monitoring','K6 CI/CD + GitOps','K7 Terraform → AKS','K8 Game day'].map((p,i)=>`<span class="${i===0?'done':i===1?'next':''}">${p}</span>`).join('<b>→</b>')}</div>
<h3>Technology map</h3>
<table><tr><th>Layer</th><th>Piece</th><th>Technology</th><th>Phase</th></tr>
${stack.map(r=>`<tr>${r.map((c,i)=>`<td${i===3?' class="ph"':''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>
<p class="small">Pages: 2 application · 3 one ride, step by step · 4 K0 on Docker Compose · 5 the lab and the k3s cluster · 6 RideOps inside Kubernetes · 7 CI/CD with GitOps · 8 Azure (K7).
✅ = built and tested · other phases = planned.</p>
</section>`;

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>RideOps architecture</title><style>
@page { size: A4 landscape; margin: 10mm 12mm; }
body { font-family: "Segoe UI", Arial, sans-serif; color:#1f2328; margin:0; }
.page { page-break-after: always; break-after: page; }
.page:last-child { page-break-after: auto; }
h1 { font-size: 24pt; color:#326ce5; margin: 0 0 6px; }
h2 { font-size: 16pt; color:#326ce5; margin: 0 0 2px; border-bottom: 2px solid #326ce5; padding-bottom: 3px; }
h3 { margin: 14px 0 6px; }
.sub { margin: 4px 0 6px; font-size: 10.5pt; color:#444; }
.lead { font-size: 11.5pt; line-height: 1.45; }
.notes { font-size: 9.5pt; color:#333; margin-top: 2px; line-height: 1.35; }
.road { display:flex; flex-wrap:wrap; align-items:center; gap:4px; font-size:9.5pt; margin: 8px 0; }
.road span { border:1.5px solid #326ce5; border-radius: 12px; padding: 2px 9px; color:#326ce5; }
.road span.done { background:#2f9e44; border-color:#2f9e44; color:#fff; }
.road span.next { background:#e8590c; border-color:#e8590c; color:#fff; }
.road b { color:#999; }
table { border-collapse: collapse; width:100%; font-size: 9.5pt; }
th, td { border:1px solid #d0d7de; padding: 3px 7px; text-align:left; }
th { background:#eef3fc; }
td.ph { white-space: nowrap; font-weight:600; }
.small { font-size: 9pt; color:#555; }
svg { display:block; max-height: 165mm; }
</style></head><body>${defs}
${cover}
${page('1 · The application (built in K0)','Who talks to whom, with the real libraries and versions. Numbers ①–⑤ = the order of one ride.',d1)}
${page('2 · One ride, step by step','Exact calls in order. dispatch is already blocked on BRPOP, so it wakes up the moment the LPUSH lands.',d2,
 '<b>Why a queue:</b> rides-api answers 201 immediately and never waits for matching · <b>Why Redis for drivers:</b> positions change every few seconds and GEOSEARCH finds the nearest in microseconds · <b>Known weak spots (game day material):</b> a ride can be lost if dispatch crashes between BRPOP and UPDATE; two dispatchers could pick the same driver.')}
${page('3 · K0: everything on one VM with Docker Compose','5 containers, one private network, 2 published ports, 1 named volume. Status: built and tested ✅',d3)}
${page('4 · K1: the lab and the k3s cluster','Hyper-V VMs on one virtual switch. The control plane is on a VM you own, so you can see and break every part.',d4)}
${page('5 · K2–K6: RideOps inside Kubernetes (target on the laptop)','Each Compose service becomes Kubernetes objects; Postgres moves to its own VM; monitoring and GitOps run next to the app.',d5)}
${page('6 · K6: CI/CD with GitOps','git push is the only deploy command. CI builds and publishes images; Argo CD (inside the cluster) pulls the change from Git.',d6)}
${page('7 · K7: the same platform on Azure (Pluralsight sandbox)','Built with Terraform every session. Same manifests; Azure provides the control plane, load balancer, registry and managed Postgres.',d7)}
</body></html>`;
fs.writeFileSync(out, html);
console.log('ok');
