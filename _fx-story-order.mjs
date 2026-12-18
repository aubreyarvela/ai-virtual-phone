// Story messages are ordered by month, day and time, NOT by year (2026-12-18 request), so a turn
// sent after moving Time Control from 2033 back to 2027 still lands below the 2033 turn.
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

const session = st.createOrGetStorySession("char_a");
const push = (iso, text) => at(iso, () => st.pushStoryMessage({ sessionId: session.id, role: "user", rawContent: text, renderedContent: text }));
const m1 = push("2033-05-01T10:00:00.000Z", "first (2033, 1 May 10:00)");
const m2 = push("2027-05-01T11:00:00.000Z", "second (2027, 1 May 11:00)");
const m3 = push("2027-05-02T09:00:00.000Z", "third (2027, 2 May)");
const ids = () => st.loadStoryMessages(session.id).map((m) => m.id);

// A: order ignores the year.
ok("A1 2027 turn after the 2033 one stays below it", JSON.stringify(ids()) === JSON.stringify([m1.id, m2.id, m3.id]), JSON.stringify(ids()));
// A2: month/day/time still decide.
const m0 = push("2040-04-30T23:00:00.000Z", "earlier date (30 Apr)");
ok("A2 an earlier month/day sorts above, whatever its year", ids()[0] === m0.id, JSON.stringify(ids()));
// A3: the stored timestamp is untouched (year still there).
ok("A3 stored createdAt keeps its year", st.loadStoryMessages(session.id).find((m) => m.id === m1.id).createdAt.startsWith("2033-"));
// A4: key helper.
ok("A4 key drops only the year", st.storyMessageOrderKey("2033-05-01T10:00:00.000Z") === "05-01T10:00:00.000Z");
ok("A5 key tolerates missing value", st.storyMessageOrderKey(undefined) === "");

// B: "delete from here" uses the same order, so it never removes turns shown above.
st.deleteStoryMessagesFrom(session.id, m2.id);
const left = ids();
ok("B1 delete-from removes the chosen turn and the ones below it", !left.includes(m2.id) && !left.includes(m3.id));
ok("B2 delete-from keeps the 2033 turn shown above", left.includes(m1.id) && left.includes(m0.id), JSON.stringify(left));

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
