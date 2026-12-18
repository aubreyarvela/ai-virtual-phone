// Story turns are shown in the order they were sent, whatever their dates (2026-12-18 request):
// x on 30-12-2033, y on 27-11-2027, z on 20-10-2034 read x, y, z. The dates themselves are kept.
// Drives the real lib/story-storage.ts through the in-memory dexie stub.
//
//   node _fx-story-order.mjs

import path from "node:path";
import { createJiti } from "jiti";

globalThis.window = globalThis;
globalThis.localStorage = {
    _m: new Map(),
    getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
    setItem(k, v) { this._m.set(k, String(v)); },
    removeItem(k) { this._m.delete(k); },
    key(i) { return [...this._m.keys()][i] ?? null; },
    get length() { return this._m.size; },
};
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.dispatchEvent = () => true;

const root = process.cwd();
const jiti = createJiti(root, { interopDefault: true, alias: { "@": root, dexie: path.join(root, "_fx-dexie-stub.mjs") } });
const st = await jiti.import("./lib/story-storage.ts");
await st.hydrateStoryStorage();

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.log("FAIL", name, extra); } };

// Push a message as if the app clock said `iso`.
const RealDate = Date;
function at(iso, fn) {
    const fixed = new RealDate(iso).getTime();
    globalThis.Date = class extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(fixed); }
        static now() { return fixed; }
    };
    try { return fn(); } finally { globalThis.Date = RealDate; }
}

// Messages saved before `seq` existed, seeded straight into the cache via the stub DB rows.
const session = st.createOrGetStorySession("char_a");
const push = (iso, text) => at(iso, () => st.pushStoryMessage({ sessionId: session.id, role: "user", rawContent: text, renderedContent: text }));
const ids = () => st.loadStoryMessages(session.id).map((m) => m.id);

// A: the user's example -- x 30-12-2033, y 27-11-2027, z 20-10-2034 must read x, y, z.
const x = push("2033-12-30T10:00:00.000Z", "x");
const y = push("2027-11-27T10:00:00.000Z", "y");
const z = push("2034-10-20T10:00:00.000Z", "z");
ok("A1 shown in the order sent: x, y, z", JSON.stringify(ids()) === JSON.stringify([x.id, y.id, z.id]), JSON.stringify(ids()));
ok("A2 seq numbers follow sending", x.seq === 0 && y.seq === 1 && z.seq === 2, `${x.seq},${y.seq},${z.seq}`);
const msgs = st.loadStoryMessages(session.id);
ok("A3 each turn keeps its own date (the character still sees it)",
  msgs[0].createdAt.startsWith("2033-12-30") && msgs[1].createdAt.startsWith("2027-11-27") && msgs[2].createdAt.startsWith("2034-10-20"));
// A4: the date of a later turn can be anything, it still goes last.
const w = push("1999-01-01T00:00:00.000Z", "w");
ok("A4 a turn dated far in the past still shows last", ids().at(-1) === w.id);

// B: "Delete Below" uses the same order.
st.deleteStoryMessagesFrom(session.id, y.id);
ok("B1 delete-from removes the chosen turn and everything after it", JSON.stringify(ids()) === JSON.stringify([x.id]), JSON.stringify(ids()));
const v = push("2020-01-01T00:00:00.000Z", "v");
ok("B2 numbering continues after a delete", ids().at(-1) === v.id && v.seq === 1, String(v.seq));

// C: older messages (no seq) keep their date order and come before numbered ones.
const legacySession = st.createOrGetStorySession("char_legacy");
const cmp = st.compareStoryMessageOrder;
const L1 = { createdAt: "2026-01-02T00:00:00.000Z" }, L2 = { createdAt: "2026-01-01T00:00:00.000Z" };
ok("C1 legacy messages sort by date among themselves", cmp(L2, L1) < 0);
ok("C2 a numbered message always follows a legacy one", cmp({ createdAt: "2000-01-01T00:00:00.000Z", seq: 0 }, L1) > 0);
ok("C3 numbered messages ignore their dates", cmp({ createdAt: "2099-01-01T00:00:00.000Z", seq: 1 }, { createdAt: "2001-01-01T00:00:00.000Z", seq: 2 }) < 0);
void legacySession;


// D: the prompt follows the same order (option A, 2026-12-18).
const sta = await jiti.import("./lib/short-term-assembler.ts");
const H = (ts, i) => ({ kind: "history", timestamp: ts, msgIdx: i });
const E = (ts, id) => ({ kind: "entry", timestamp: ts, entryId: id });
const merged = sta.mergeHistoryInSendOrder([
  H("2033-12-30T10:00:00.000Z", 0), H("2027-11-27T10:00:00.000Z", 1), H("2034-10-20T10:00:00.000Z", 2),
  E("2030-01-01T00:00:00.000Z", "e2030"), E("2020-01-01T00:00:00.000Z", "e2020"), E("2040-01-01T00:00:00.000Z", "e2040"),
]);
const order = merged.map((p) => p.kind === "history" ? `h${p.msgIdx}` : p.entryId);
ok("D1 history keeps send order x, y, z", JSON.stringify(order.filter((k) => k[0] === "h")) === JSON.stringify(["h0", "h1", "h2"]), order.join(","));
ok("D2 other-app events keep date order", JSON.stringify(order.filter((k) => k[0] === "e")) === JSON.stringify(["e2020", "e2030", "e2040"]), order.join(","));
ok("D3 events slot in by date around the turns", order.join(",") === "e2020,e2030,h0,h1,h2,e2040", order.join(","));

const hist = [
  { id: "x", role: "user", content: "x", createdAt: "2033-12-30T10:00:00.000Z" },
  { id: "y", role: "assistant", content: "y", createdAt: "2027-11-27T10:00:00.000Z" },
  { id: "z", role: "user", content: "z", createdAt: "2034-10-20T10:00:00.000Z" },
];
const histOrder = (ctx) => ctx.unifiedRecentItems.filter((i) => i.kind === "history").map((i) => ctx.truncatedHistory[i.historyIndex].id).join(",");
const sendCtx = sta.prepareShortTermContext("char_a", "story", { userName: "U", history: hist, historyInSendOrder: true });
ok("D4 story prompt lists x, y, z", histOrder(sendCtx) === "x,y,z", histOrder(sendCtx));
const dateCtx = sta.prepareShortTermContext("char_a", "story", { userName: "U", history: hist });
ok("D5 without the option it still sorts by date (other apps unchanged)", histOrder(dateCtx) === "y,x,z", histOrder(dateCtx));
const engineSrc = (await import("node:fs")).readFileSync("lib/story-engine.ts", "utf8");
ok("D6 story engine turns the option on", /historyInSendOrder:\s*true/.test(engineSrc));

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
