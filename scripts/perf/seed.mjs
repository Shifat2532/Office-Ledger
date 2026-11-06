#!/usr/bin/env node
// Performance dataset generator (development tool, not shipped).
//
//   DATABASE_URL=postgresql://.../office_ledger_perf node scripts/perf/seed.mjs
//
// Refuses to run unless the database name ends in "_perf" and is empty, so it can
// never touch a real database. Reproducible (seeded PRNG). Builds a realistic
// account: uneven unit sizes, joins/leaves/transfers/promotions spread over 12
// months, ~100 sessions of different programmes and scopes, and ~400k attendance
// rows with per-person reliability and per-session variation.

import { PrismaClient } from "@prisma/client";
import { hash } from "@node-rs/argon2";
import { randomUUID } from "node:crypto";

const url = process.env.DATABASE_URL ?? "";
const dbName = (/\/([^/?]+)(\?|$)/.exec(url) ?? [])[1];
if (!dbName || !dbName.endsWith("_perf")) {
  console.error(`Refusing to run: database "${dbName}" is not a *_perf database.`);
  process.exit(2);
}

// ---- deterministic PRNG
let seed = 20261106;
const rnd = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const weighted = (items, w) => {
  const total = w.reduce((s, x) => s + x, 0);
  let r = rnd() * total;
  for (let i = 0; i < items.length; i++) if ((r -= w[i]) <= 0) return items[i];
  return items[items.length - 1];
};

// ---- dates (YYYY-MM-DD, UTC)
const D = (s) => new Date(`${s}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => {
  const d = D(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
const monthStart = (s) => `${s.slice(0, 7)}-01`;
const months = [];
{
  let m = monthStart(today);
  for (let i = 0; i < 12; i++) {
    months.unshift(m);
    m = monthStart(addDays(m, -1));
  }
}
const WINDOW_START = months[0];
const randDate = (from, to) => addDays(from, int(0, Math.max(0, (D(to) - D(from)) / 86400000)));

const FIRST = ["আব্দুল্লাহ", "মোহাম্মদ", "হাসান", "হোসেন", "রফিক", "শফিক", "তানভীর", "নাফিস", "রিফাত", "সাকিব", "মাহমুদ", "ইমরান", "সাজিদ", "খালিদ", "নাঈম", "আরিফ", "মুনতাসির", "ফাহিম", "জুবায়ের", "তাসনিম", "বদরুদ্দিন", "মুশফিকুর", "সাব্বির", "ইসফার", "আমিমুল"];
const LAST = ["রহমান", "হোসেন", "আহমেদ", "ইসলাম", "আলী", "মাহমুদ", "উদ্দিন", "হাসান", "চৌধুরী", "সরকার", "মিয়া", "খান", "ভূঁইয়া", "শেখ", "সিদ্দিকী"];
const DEPTS = ["ইসিই", "সিএসই", "ইইই", "মেকানিক্যাল", "সিভিল", "আর্কিটেকচার", "ইউআরপি", "কেমিক্যাল", null];

async function main() {
  const prisma = new PrismaClient();
  const t0 = Date.now();
  if ((await prisma.account.count()) > 0) {
    console.error("Refusing to run: the perf database is not empty.");
    process.exit(2);
  }

  // ---------------- organisation
  const accountId = randomUUID();
  await prisma.account.create({ data: { id: accountId, name: "পারফরম্যান্স শাখা", rootLevel: "SHAKHA" } });
  const units = [];
  const root = { id: randomUUID(), parentId: null, level: "SHAKHA", name: "পারফরম্যান্স শাখা", weight: 0.4 };
  units.push(root);
  for (let t = 1; t <= 8; t++) {
    const thana = { id: randomUUID(), parentId: root.id, level: "THANA", name: `থানা ${t}`, weight: 0.5 };
    units.push(thana);
    for (let w = 1; w <= int(4, 6); w++) {
      const ward = { id: randomUUID(), parentId: thana.id, level: "WARD", name: `থানা ${t} ওয়ার্ড ${w}`, weight: 0.3 + rnd() * 2.7 };
      units.push(ward);
      if (rnd() < 0.5) for (let u = 1; u <= int(1, 3); u++) units.push({ id: randomUUID(), parentId: ward.id, level: "UPOSHAKHA", name: `ওয়ার্ড ${t}.${w} উপশাখা ${u}`, weight: 0.2 + rnd() * 1.2 });
    }
  }
  for (const level of ["SHAKHA", "THANA", "WARD", "UPOSHAKHA"]) {
    await prisma.orgUnit.createMany({
      data: units.filter((u) => u.level === level).map((u, i) => ({ id: u.id, accountId, parentId: u.parentId, level: u.level, name: u.name, sortOrder: i })),
    });
  }
  const children = new Map();
  for (const u of units) if (u.parentId) children.set(u.parentId, [...(children.get(u.parentId) ?? []), u.id]);
  const subtree = (id) => {
    const out = new Set([id]);
    const st = [id];
    while (st.length) for (const c of children.get(st.pop()) ?? []) (out.add(c), st.push(c));
    return out;
  };
  const passwordHash = await hash("secret123", { memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 });
  await prisma.user.create({ data: { accountId, username: "perf", passwordHash, role: "ACCOUNT_OWNER", scopeOrgUnitId: root.id } });
  console.log(`units: ${units.length}`);

  // ---------------- people & memberships
  const LEDGERS = [
    ["SATHI", 4700],
    ["KORMI", 200],
    ["SODOSSO", 100],
  ];
  const persons = [];
  const memberships = [];
  const assignments = [];
  const unitIds = units.map((u) => u.id);
  const unitW = units.map((u) => u.weight);
  let seq = 0;
  const mk = (personId, ledgerType, joiningDate, leftDate, status, unitPlan, promotedFromId = null) => {
    const id = randomUUID();
    memberships.push({ id, accountId, personId, ledgerType, joiningDate: D(joiningDate), leftDate: leftDate ? D(leftDate) : null, status, promotedFromId, reliability: 0 });
    unitPlan.forEach((p, i) => assignments.push({ id: randomUUID(), memberId: id, orgUnitId: p.unit, effectiveFrom: D(p.from), effectiveTo: p.to ? D(p.to) : null }));
    return id;
  };
  for (const [ledger, n] of LEDGERS) {
    for (let i = 0; i < n; i++) {
      seq++;
      const personId = randomUUID();
      const name = `${pick(FIRST)} ${pick(LAST)} ${seq}`;
      persons.push({
        id: personId,
        accountId,
        seq,
        code: `M-${String(seq).padStart(5, "0")}`,
        name,
        nameNormalized: name.toLowerCase(),
        mobile: rnd() < 0.7 ? `017${String(10000000 + seq).slice(-8)}` : null,
        mobileNormalized: null,
        department: pick(DEPTS),
        series: rnd() < 0.8 ? String(int(15, 24)) : null,
      });
      const p = persons[persons.length - 1];
      p.mobileNormalized = p.mobile;
      const unit = weighted(unitIds, unitW);
      const joinedInWindow = rnd() < 0.15;
      const joining = joinedInWindow ? randDate(WINDOW_START, today) : randDate(addDays(WINDOW_START, -540), addDays(WINDOW_START, -1));
      const roll = rnd();
      let id;
      if (ledger === "SATHI" && roll < 0.03 && joining < addDays(today, -60)) {
        // promoted from কর্মী during the window
        const promo = randDate(addDays(joining > WINDOW_START ? joining : WINDOW_START, 30), addDays(today, -1));
        const kormi = mk(personId, "KORMI", joining, addDays(promo, -1), "PROMOTED", [{ unit, from: joining, to: addDays(promo, -1) }]);
        id = mk(personId, "SATHI", promo, null, "ACTIVE", [{ unit, from: promo, to: null }], kormi);
      } else if (roll < 0.11 && joining < addDays(today, -45)) {
        const left = randDate(addDays(joining > WINDOW_START ? joining : WINDOW_START, 30), addDays(today, -1));
        id = mk(personId, ledger, joining, left, "INACTIVE", [{ unit, from: joining, to: left }]);
      } else if (roll < 0.17 && joining < addDays(today, -45)) {
        const moveOn = randDate(addDays(joining > WINDOW_START ? joining : WINDOW_START, 20), addDays(today, -1));
        const to = weighted(unitIds, unitW);
        id = mk(personId, ledger, joining, null, "ACTIVE", to === unit ? [{ unit, from: joining, to: null }] : [
          { unit, from: joining, to: addDays(moveOn, -1) },
          { unit: to, from: moveOn, to: null },
        ]);
      } else {
        id = mk(personId, ledger, joining, null, "ACTIVE", [{ unit, from: joining, to: null }]);
      }
      void id;
    }
  }
  // per-person reliability: 60% reliable, 30% medium, 10% poor
  const reliability = new Map(persons.map((p) => [p.id, weighted([0.92, 0.72, 0.4], [60, 30, 10])]));
  const B = 5000;
  for (let i = 0; i < persons.length; i += B) await prisma.person.createMany({ data: persons.slice(i, i + B) });
  await prisma.account.update({ where: { id: accountId }, data: { personSeq: seq } });
  // insert memberships so that promoted-from rows exist first
  const ms = memberships.map(({ reliability: _r, ...m }) => m);
  const first = ms.filter((m) => !m.promotedFromId);
  const second = ms.filter((m) => m.promotedFromId);
  for (const part of [first, second]) for (let i = 0; i < part.length; i += B) await prisma.member.createMany({ data: part.slice(i, i + B) });
  for (let i = 0; i < assignments.length; i += B) await prisma.memberAssignment.createMany({ data: assignments.slice(i, i + B) });
  console.log(`persons: ${persons.length}, memberships: ${ms.length}, assignments: ${assignments.length}`);

  // ---------------- programmes & sessions (≈100 over 12 months)
  const progDefs = [
    ["SATHI", "সাথী বৈঠক"],
    ["SATHI", "কুরআন ক্লাস"],
    ["SATHI", "আলোচনা চক্র"],
    ["SATHI", "প্রশিক্ষণ"],
    ["KORMI", "কর্মী বৈঠক"],
    ["SODOSSO", "সদস্য বৈঠক"],
  ];
  const progs = {};
  for (const [i, [ledgerType, name]] of progDefs.entries()) {
    const p = await prisma.programme.create({ data: { accountId, ledgerType, name, orgUnitId: root.id, sortOrder: i } });
    progs[name] = p;
  }
  const thanas = units.filter((u) => u.level === "THANA");
  const sessions = [];
  const lastDay = (m) => {
    const d = addDays(monthStart(addDays(m, 32)), -1);
    return d > today ? today : d;
  };
  // Distinct days per month so programmes rarely collide; mostly shakha-wide sessions.
  for (const m of months) {
    const end = lastDay(m);
    const days = Math.max(1, (D(end) - D(m)) / 86400000 + 1);
    const plan = [
      ["সাথী বৈঠক", root.id, 2],
      ["কুরআন ক্লাস", root.id, 3],
      ["আলোচনা চক্র", root.id, 2],
      ["আলোচনা চক্র", pick(thanas).id, 1],
      ["প্রশিক্ষণ", root.id, rnd() < 0.3 ? 1 : 0],
    ];
    const want = plan.reduce((n, p) => n + p[2], 0);
    const step = days / want;
    let k = 0;
    for (const [name, unit, n] of plan)
      for (let i = 0; i < n; i++, k++) sessions.push({ programme: progs[name], unit, heldOn: addDays(m, Math.min(days - 1, Math.floor(k * step + rnd() * step))) });
  }
  for (const m of [months[1], months[5], months[9]]) sessions.push({ programme: progs["কর্মী বৈঠক"], unit: root.id, heldOn: randDate(m, lastDay(m)) });
  for (const m of [months[3], months[8]]) sessions.push({ programme: progs["সদস্য বৈঠক"], unit: root.id, heldOn: randDate(m, lastDay(m)) });
  // de-duplicate (programme, unit, day)
  const seen = new Set();
  const uniq = sessions.filter((s) => {
    const k = `${s.programme.id}:${s.unit}:${s.heldOn}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  uniq.sort((a, b) => a.heldOn.localeCompare(b.heldOn));
  const created = [];
  for (const s of uniq) {
    created.push(
      await prisma.programmeSession.create({
        data: { accountId, programmeId: s.programme.id, programmeName: s.programme.name, ledgerType: s.programme.ledgerType, orgUnitId: s.unit, heldOn: D(s.heldOn) },
      }),
    );
  }
  console.log(`sessions: ${created.length}`);

  // ---------------- attendance
  const asgBy = new Map();
  for (const a of assignments) asgBy.set(a.memberId, [...(asgBy.get(a.memberId) ?? []), a]);
  let total = 0;
  for (const s of created) {
    const d = iso(s.heldOn);
    const allowed = subtree(s.orgUnitId);
    const unmarkedRate = d >= addDays(today, -7) ? 0.2 : 0.02 + rnd() * 0.05;
    const rows = [];
    for (const m of memberships) {
      if (m.ledgerType !== s.ledgerType) continue;
      const j = iso(m.joiningDate);
      if (d < j || (m.leftDate && d > iso(m.leftDate))) continue;
      const a = asgBy.get(m.id).find((x) => iso(x.effectiveFrom) <= d && (!x.effectiveTo || iso(x.effectiveTo) >= d));
      if (!a || !allowed.has(a.orgUnitId)) continue;
      if (rnd() < unmarkedRate) continue;
      const rel = reliability.get(m.personId);
      let status;
      if (rnd() < rel) status = rnd() < 0.12 ? "LATE" : "PRESENT";
      else status = rnd() < 0.55 ? "LEAVE" : "ABSENT";
      rows.push({ sessionId: s.id, memberId: m.id, status, orgUnitIdSnapshot: a.orgUnitId });
    }
    for (let i = 0; i < rows.length; i += B) await prisma.attendance.createMany({ data: rows.slice(i, i + B) });
    total += rows.length;
    process.stdout.write(`\rattendance: ${total}`);
  }
  console.log(`\ndone in ${Math.round((Date.now() - t0) / 1000)}s`);
  await prisma.$executeRawUnsafe("ANALYZE");
  await prisma.$disconnect();
}

await main();
