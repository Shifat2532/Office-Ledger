#!/usr/bin/env node
// Performance benchmark harness (development tool, not shipped).
//
//   node scripts/perf/bench.mjs --label before [--runs 7] [--only S07,S10]
//
// Expects a production server (`next start`) on BENCH_URL (default
// http://localhost:3200) connected to the *_perf database given in DATABASE_URL.
// For every scenario: restarts PostgreSQL + the app server (cold), measures the
// first request, then N warm requests. Records wall time, response size,
// CPU time and peak RSS of the server process tree (incl. Chromium).

import { execSync, spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";

const BASE = process.env.BENCH_URL || "http://localhost:3200";
const PORT = new URL(BASE).port;
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const LABEL = opt("--label", "run");
const RUNS = Number(opt("--runs", "7"));
const ONLY = opt("--only", "")?.split(",").filter(Boolean) ?? [];
const NO_COLD = args.includes("--no-cold");
const PERF_DB = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]+_perf(\?|$)/.test(PERF_DB)) {
  console.error("DATABASE_URL must point at a *_perf database (never production or dev).");
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// ---------------- process tree metrics (Linux /proc)
const CLK = 100; // USER_HZ
function procTree(root) {
  const kids = new Map();
  for (const d of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
    try {
      const st = readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[1]);
      kids.set(ppid, [...(kids.get(ppid) ?? []), Number(d)]);
    } catch {}
  }
  const out = [];
  const st = [root];
  while (st.length) {
    const p = st.pop();
    out.push(p);
    st.push(...(kids.get(p) ?? []));
  }
  return out;
}
function treeStats(root) {
  let cpuTicks = 0;
  let rssKb = 0;
  for (const p of procTree(root)) {
    try {
      const st = readFileSync(`/proc/${p}/stat`, "utf8");
      const f = st.slice(st.lastIndexOf(")") + 2).split(" ");
      cpuTicks += Number(f[11]) + Number(f[12]) + Number(f[13]) + Number(f[14]); // utime stime cutime cstime
      const m = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"));
      if (m) rssKb += Number(m[1]);
    } catch {}
  }
  return { cpuMs: (cpuTicks * 1000) / CLK, rssMb: rssKb / 1024 };
}

// ---------------- server lifecycle
let server = null;
async function startServer() {
  // Only one app server may run so that CPU/RSS are attributable.
  for (const pat of [`next start -p ${PORT}`, "next-server"]) {
    try {
      execSync(`pkill -f "${pat}"`, { stdio: "ignore" });
    } catch {}
  }
  for (let i = 0; i < 50; i++) {
    try {
      execSync('pgrep -f "next-server"', { stdio: "ignore" });
      await sleep(100);
    } catch {
      break;
    }
  }
  server = spawn("npx", ["next", "start", "-p", PORT], {
    env: { ...process.env, DATABASE_URL: PERF_DB, APP_ORIGIN: BASE, NEXT_TELEMETRY_DISABLED: "1", ALLOW_SIGNUP: "false" },
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/login`)).ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error("server did not start");
}
function serverPid() {
  return Number(execSync(`pgrep -f "next-server" | head -1`).toString().trim());
}
function restartPostgres() {
  execSync("pg_ctlcluster 16 main restart", { stdio: "ignore" });
}

let cookie = "";
async function login() {
  for (let i = 0; ; i++) {
    try {
      return await loginOnce();
    } catch (e) {
      if (i >= 10) throw e;
      await sleep(500);
    }
  }
}
async function loginOnce() {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ username: "perf", password: "secret123" }),
  });
  if (!r.ok) throw new Error(`login failed ${r.status}: ${(await r.text()).slice(0, 200)}`);
  cookie = r.headers.get("set-cookie").split(";")[0];
}
const api = (path, init = {}) => fetch(`${BASE}${path}`, { ...init, headers: { cookie, origin: BASE, ...(init.headers ?? {}) } });

async function measure(fn) {
  const pid = serverPid();
  const s0 = treeStats(pid);
  let peak = s0.rssMb;
  let stop = false;
  const poll = (async () => {
    while (!stop) {
      peak = Math.max(peak, treeStats(pid).rssMb);
      await sleep(25);
    }
  })();
  const t0 = performance.now();
  const res = await fn();
  const buf = Buffer.from(await res.arrayBuffer());
  const ms = performance.now() - t0;
  stop = true;
  await poll;
  const s1 = treeStats(pid);
  if (!res.ok && res.status !== 409) throw new Error(`HTTP ${res.status}: ${buf.toString().slice(0, 200)}`);
  return { ms, bytes: buf.length, cpuMs: s1.cpuMs - s0.cpuMs, peakRssMb: Math.max(peak, s1.rssMb), body: buf, status: res.status };
}

// ---------------- scenarios
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
const Y = Number(today.slice(0, 4));
const M = Number(today.slice(5, 7));
const prev = M === 1 ? { y: Y - 1, m: 12 } : { y: Y, m: M - 1 };
const months12 = [];
for (let i = 11, y = Y, m = M; i >= 0; i--) {
  months12.unshift(`${y}-${String(m).padStart(2, "0")}`);
  m--;
  if (!m) (m = 12), y--;
}

async function context() {
  await login();
  const sessionsPrev = (await (await api(`/api/ledgers/sathi/sessions?year=${prev.y}&month=${prev.m}`)).json()).sessions;
  const largest = sessionsPrev.sort((a, b) => b.counts.recorded - a.counts.recorded)[0];
  const sessionsNow = (await (await api(`/api/ledgers/sathi/sessions?year=${Y}&month=${M}`)).json()).sessions;
  const writable = sessionsNow.find((s) => s.unitPath && !s.locked && s.heldOn <= today && s.programmeName !== "আলোচনা চক্র") ?? sessionsNow[0];
  const units = (await (await api(`/api/ledgers/sathi/units`)).json()).units;
  const thana = units.find((u) => u.level === "THANA");
  return { largest, writable, thana };
}

function scenarios(c) {
  const q12 = `months=${months12.join(",")}`;
  return [
    ["S01", "জনশক্তি তালিকা — পাতা ১ (ইউনিট অনুযায়ী)", () => api(`/api/ledgers/sathi/members`)],
    ["S02", "জনশক্তি তালিকা — নাম খোঁজা", () => api(`/api/ledgers/sathi/members?q=${encodeURIComponent("রহমান")}`)],
    ["S03", "জনশক্তি তালিকা — গভীর পাতা (১৫০), নাম অনুযায়ী", () => api(`/api/ledgers/sathi/members?page=150&sort=name&status=ALL`)],
    ["S04", "জনশক্তি তালিকা — থানা ফিল্টার", () => api(`/api/ledgers/sathi/members?unitId=${c.thana.id}`)],
    ["S05", "স্তরভিত্তিক সংখ্যা", () => api(`/api/ledgers/sathi/units`)],
    ["S06", "সেশন তালিকা (মাস)", () => api(`/api/ledgers/sathi/sessions?year=${prev.y}&month=${prev.m}`)],
    ["S07", `উপস্থিতি শীট (${c.largest.counts.recorded} জন)`, () => api(`/api/sessions/${c.largest.id}/sheet`)],
    ["S08", "উপস্থিতি সংরক্ষণ — ৫০০ পরিবর্তন", async () => {
      const sheet = await (await api(`/api/sessions/${c.writable.id}/sheet`)).json();
      const st = ["PRESENT", "LATE", "LEAVE", "ABSENT"];
      const flip = Math.floor(Math.random() * 4);
      const changes = sheet.rows.slice(0, 500).map((r, i) => ({ memberId: r.memberId, status: st[(i + flip) % 4], expectedVersion: r.version }));
      return api(`/api/sessions/${c.writable.id}/attendance`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ changes }) });
    }],
    ["S09", "মাসিক রিপোর্ট JSON", () => api(`/api/ledgers/sathi/reports/monthly?year=${prev.y}&month=${prev.m}`)],
    ["S10", "১২ মাসের রিপোর্ট JSON", () => api(`/api/ledgers/sathi/reports/multi?${q12}`)],
    ["S11", "মাসিক রিপোর্ট PDF", () => api(`/api/ledgers/sathi/reports/monthly?year=${prev.y}&month=${prev.m}&format=pdf`)],
    ["S12", "১২ মাসের রিপোর্ট PDF", () => api(`/api/ledgers/sathi/reports/multi?${q12}&format=pdf`)],
    ["S12b", "১২ মাসের PDF — একটি থানা", () => api(`/api/ledgers/sathi/reports/multi?${q12}&unitId=${c.thana.id}&format=pdf`)],
    ["S13", "মাসিক রিপোর্ট Excel", () => api(`/api/ledgers/sathi/reports/monthly?year=${prev.y}&month=${prev.m}&format=xlsx`)],
    ["S14", "১২ মাসের রিপোর্ট Excel", () => api(`/api/ledgers/sathi/reports/multi?${q12}&format=xlsx`)],
    ["S15", "জনশক্তি Export Excel (সব)", () => api(`/api/ledgers/sathi/export?status=ALL`)],
    ["S16", "ড্যাশবোর্ড পাতা (SSR)", () => api(`/dashboard`)],
  ];
}

async function main() {
  mkdirSync("e2e/.output", { recursive: true });
  await startServer();
  let c = await context();
  const results = [];
  const heavy = new Set(["S12", "S12b", "S14"]);
  for (const [id, name, fn] of scenarios(c)) {
    if (ONLY.length && !ONLY.includes(id)) continue;
    const runs = heavy.has(id) ? Math.min(RUNS, 3) : RUNS;
    let cold = null;
    const warm = [];
    try {
      if (!NO_COLD) {
        restartPostgres();
        await startServer();
        c = await context();
        const fresh = scenarios(c).find((s) => s[0] === id)[2];
        cold = await measure(fresh);
      }
      const cur = scenarios(c).find((s) => s[0] === id)[2];
      for (let i = 0; i < runs; i++) warm.push(await measure(cur));
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e).slice(0, 160);
      results.push({ id, name, failed: msg });
      console.log(`${id} ${name.padEnd(40)} FAILED: ${msg}`);
      await startServer();
      c = await context();
      continue;
    }
    const r = {
      id,
      name,
      cold: cold && { ms: Math.round(cold.ms), cpuMs: Math.round(cold.cpuMs), peakRssMb: Math.round(cold.peakRssMb) },
      warm: {
        runs,
        medianMs: Math.round(median(warm.map((w) => w.ms))),
        minMs: Math.round(Math.min(...warm.map((w) => w.ms))),
        maxMs: Math.round(Math.max(...warm.map((w) => w.ms))),
        medianCpuMs: Math.round(median(warm.map((w) => w.cpuMs))),
        peakRssMb: Math.round(Math.max(...warm.map((w) => w.peakRssMb))),
      },
      bytes: warm[warm.length - 1].bytes,
      status: warm[warm.length - 1].status,
    };
    if ((id === "S11" || id === "S12" || id === "S12b") && r.status === 200) {
      const f = `e2e/.output/bench-${LABEL}-${id}.pdf`;
      writeFileSync(f, warm[warm.length - 1].body);
      try {
        r.pdfPages = Number(/Pages:\s+(\d+)/.exec(execSync(`pdfinfo ${f}`).toString())[1]);
      } catch {}
    }
    results.push(r);
    console.log(
      `${id} ${name.padEnd(40)} cold=${r.cold?.ms ?? "-"}ms  warm median=${r.warm.medianMs}ms [${r.warm.minMs}-${r.warm.maxMs}]  cpu=${r.warm.medianCpuMs}ms  peakRSS=${r.warm.peakRssMb}MB  size=${(r.bytes / 1024).toFixed(1)}KB${r.pdfPages ? `  pages=${r.pdfPages}` : ""}${r.status !== 200 ? `  HTTP ${r.status}` : ""}`,
    );
  }
  writeFileSync(`e2e/.output/bench-${LABEL}.json`, JSON.stringify({ label: LABEL, at: new Date().toISOString(), results }, null, 2));
  try {
    process.kill(-server.pid);
  } catch {}
  try {
    execSync(`pkill -f "next start -p ${PORT}"`, { stdio: "ignore" });
  } catch {}
}

await main();
