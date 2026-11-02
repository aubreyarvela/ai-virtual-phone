// Fixture for carrying the manual clock into sandboxed custom-app iframes: the shim is executed
// for real inside a vm context that stands in for the frame (its own Date, its own window),
// driven with the exact messages the host builder produces.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import vm from "node:vm";
const require = createRequire(import.meta.url);
const jiti = require("jiti")(import.meta.url, { alias: { "@": path.resolve(".") } });

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : (fail++, console.log("FAIL", name, "\n  got ", JSON.stringify(got), "\n  want", JSON.stringify(want)));
};
const yes = (name, cond, info = "") => { cond ? pass++ : (fail++, console.log("FAIL", name, info)); };
const near = (name, got, want, tol = 250) => yes(name, Math.abs(got - want) <= tol, `got ${got}, want ${want} +/- ${tol}`);

const F = jiti("./lib/virtual-clock-frame.ts");
const DAY = 86400e3;

// A stand-in for the iframe: a fresh global with its own Date, a parent, and a message hook.
function makeFrame(offset, frameId = "frame_1") {
  const ctx = vm.createContext({});
  const handlers = [];
  ctx.addEventListener = (type, fn) => { if (type === "message") handlers.push(fn); };
  vm.runInContext("this.window = this; this.parent = { id: 'host' };", ctx);
  const shim = F.buildFrameClockShim(offset, frameId).replace(/^<script>\s*/, "").replace(/\s*<\/script>$/, "");
  vm.runInContext(shim, ctx);
  const run = code => vm.runInContext(code, ctx);
  const send = (data, fromParent = true) => handlers.forEach(h => h({ data, source: fromParent ? run("parent") : { id: "someone else" } }));
  return { ctx, run, send, handlers, shim, rerun: () => vm.runInContext(shim, ctx) };
}

// ---- A: the shifted Date inside the frame ------------------------------------------------
{
  const f = makeFrame(2 * DAY);
  near("A1 Date.now is shifted forward", f.run("Date.now()"), Date.now() + 2 * DAY);
  near("A2 new Date() is shifted", f.run("new Date().getTime()"), Date.now() + 2 * DAY);
  eq("A3 new Date(0) untouched", f.run("new Date(0).getTime()"), 0);
  eq("A4 new Date(y,m,d) untouched", f.run("new Date(2020, 5, 1).getFullYear()"), 2020);
  eq("A5 new Date(string) untouched", f.run("new Date('2020-06-01T00:00:00Z').toISOString()"), "2020-06-01T00:00:00.000Z");
  eq("A6 Date.UTC passes through", f.run("Date.UTC(2020, 0, 1)"), Date.UTC(2020, 0, 1));
  eq("A7 Date.parse passes through", f.run("Date.parse('2020-01-01T00:00:00Z')"), Date.parse("2020-01-01T00:00:00Z"));
  eq("A8 Date() without new is a string", f.run("typeof Date()"), "string");
  eq("A9 instanceof holds", f.run("new Date() instanceof Date"), true);
  eq("A10 constructor holds", f.run("new Date().constructor === Date"), true);
  eq("A11 JSON round trip", f.run("JSON.stringify({ a: new Date(86400000) })"), '{"a":"1970-01-02T00:00:00.000Z"}');
  eq("A12 subclass works and follows the shift", f.run("class S extends Date {}; var s = new S(); s instanceof S && s instanceof Date && Math.abs(s.getTime() - Date.now()) < 50"), true);
  const t0 = f.run("Date.now()");
  const wait = Date.now() + 120; while (Date.now() < wait) { /* spin */ }
  const t1 = f.run("Date.now()");
  yes("A13 keeps running (not frozen)", t1 - t0 >= 100 && t1 - t0 < 400, `advanced ${t1 - t0}`);
}
{
  const f = makeFrame(-3 * DAY);
  near("A14 negative offset moves back", f.run("Date.now()"), Date.now() - 3 * DAY);
}
{
  const f = makeFrame(0);
  near("A15 zero offset is the real time", f.run("Date.now()"), Date.now());
}
{
  const f = makeFrame(NaN);
  near("A16 NaN offset is treated as zero", f.run("Date.now()"), Date.now());
}
{
  const f = makeFrame(1234.6);
  near("A17 a fractional offset is rounded, not rejected", f.run("Date.now()"), Date.now() + 1235);
}

// ---- B: live updates from the host, using the host's own message builder -----------------
{
  const f = makeFrame(DAY, "frame_b");
  f.send(F.buildFrameClockMessage("frame_b", 5 * DAY));
  near("B1 host message changes the offset", f.run("Date.now()"), Date.now() + 5 * DAY);
  f.send(F.buildFrameClockMessage("frame_b", 0));
  near("B2 back to real time", f.run("Date.now()"), Date.now());
  f.send(F.buildFrameClockMessage("frame_b", -DAY));
  near("B3 negative offset from the host", f.run("Date.now()"), Date.now() - DAY);

  f.send(F.buildFrameClockMessage("another_frame", 9 * DAY));
  near("B4 a message for another frame is ignored", f.run("Date.now()"), Date.now() - DAY);
  f.send(F.buildFrameClockMessage("frame_b", 9 * DAY), false);
  near("B5 a message not sent by the parent is ignored", f.run("Date.now()"), Date.now() - DAY);
  f.send({ source: "somebody-else", type: "clock", frameId: "frame_b", offset: 9 * DAY });
  near("B6 a message with the wrong source is ignored", f.run("Date.now()"), Date.now() - DAY);
  f.send({ ...F.buildFrameClockMessage("frame_b", 9 * DAY), type: "response" });
  near("B7 a message of another type is ignored", f.run("Date.now()"), Date.now() - DAY);
  f.send({ ...F.buildFrameClockMessage("frame_b", 0), offset: "soon" });
  near("B8 a non-numeric offset is ignored", f.run("Date.now()"), Date.now() - DAY);
  f.send(null);
  f.send("hello");
  near("B9 junk messages do not break it", f.run("Date.now()"), Date.now() - DAY);
  eq("B10 builder emits the shape the shim accepts", F.buildFrameClockMessage("x", 12.4), { source: F.FRAME_HOST_SOURCE, type: F.FRAME_CLOCK_MESSAGE_TYPE, frameId: "x", offset: 12 });
  eq("B11 builder cleans a bad offset", F.buildFrameClockMessage("x", Infinity).offset, 0);
}

// ---- C: running the shim twice must not double-apply the offset -------------------------------
{
  const f = makeFrame(2 * DAY);
  f.rerun();
  near("C1 a second run is a no-op", f.run("Date.now()"), Date.now() + 2 * DAY);
  eq("C2 still exactly one message listener", f.handlers.length, 1);
}

// ---- D: how the runner splices it in -----------------------------------------------------------
{
  const shim = F.buildFrameClockShim(DAY, "custom_app_123_abc");
  yes("D1 the shim has no dollar sign (String.replace would mangle it)", !shim.includes("$"));
  const doc = '<!doctype html><html><head lang="en"><title>x</title></head><body></body></html>';
  const out = doc.replace(/<head([^>]*)>/i, `<head$1>${shim}`);
  yes("D2 spliced through String.replace the shim survives intact", out.includes(shim));
  yes("D3 and it sits before everything else in <head>", out.indexOf(shim) < out.indexOf("<title>"));
  const tricky = F.buildFrameClockShim(DAY, 'a"b$&c');
  yes("D4 a hostile frame id cannot break out of the script", (() => { try { new vm.Script(tricky.replace(/^<script>/, "").replace(/<\/script>$/, "")); return true; } catch { return false; } })());
}

// ---- E: wiring in the runner ---------------------------------------------------------------------
{
  const src = fs.readFileSync("components/app-market/custom-app-runner.tsx", "utf8");
  yes("E1 runner imports both helpers", /buildFrameClockMessage, buildFrameClockShim/.test(src) && /getVirtualClockOffset, subscribeVirtualClock/.test(src));
  yes("E2 shim is put in front of the bridge", /buildFrameClockShim\(getVirtualClockOffset\(\), frameId\) \+ bridge/.test(src));
  yes("E3 the head/body/prefix insertion still uses that combined string", /\$\{safeBridge\}/.test(src));
  yes("E4 runner subscribes to clock changes and messages the frame", /subscribeVirtualClock\(\(\) => \{[\s\S]{0,200}buildFrameClockMessage\(frameId, getVirtualClockOffset\(\)\)/.test(src));
  const memoLine = src.split("\n").find(l => l.includes("const srcDoc = useMemo")) || "";
  yes("E5 srcDoc is not rebuilt when the clock changes (that would reload the app)", memoLine.length > 0 && !/Clock|offset|Offset/.test(memoLine.replace("createCustomAppSrcDoc", "")), memoLine);
  yes("E6 the sandbox still has no same-origin", /sandbox="allow-scripts allow-downloads"/.test(src));
}
{
  const lib = fs.readFileSync("lib/virtual-clock-frame.ts", "utf8");
  yes("E7 no freeze mode", !/frozen|freeze/i.test(lib.replace(/\/\/.*$/gm, "")));
  yes("E8 no control characters in the new file", (() => { for (const c of fs.readFileSync("lib/virtual-clock-frame.ts")) if (c < 9 || (c > 13 && c < 32) || c === 127) return false; return true; })());
}

console.log(`${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
