// lib/virtual-clock-frame.ts
// Carries the manual clock (lib/virtual-clock.ts) into a sandboxed iframe.
//
// Custom apps (WithU and friends) run in <iframe sandbox="allow-scripts"> with an opaque origin:
// the iframe has its OWN `Date`, so the host's replacement never reaches it, and it cannot read
// the host's localStorage either. So the host hands it a plain number instead: the OFFSET
// (virtual time minus real time). Virtual time keeps running at real speed, which means the
// offset is constant between changes, and a frame only needs `Date.now() + offset`.
//
// The shim must run before any of the app's own scripts, and the runner inserts it through
// String.replace, where `$&`, `$1` and friends are special in the replacement text. So the shim
// source below must never contain a dollar sign.

export const FRAME_HOST_SOURCE = "ai-phone-custom-app-host";
export const FRAME_CLOCK_MESSAGE_TYPE = "clock";

function cleanOffset(offsetMs: number): number {
  return Number.isFinite(offsetMs) ? Math.round(offsetMs) : 0;
}

/** A complete `<script>` element to put at the very top of the frame's document. */
export function buildFrameClockShim(offsetMs: number, frameId: string): string {
  return `<script>
(function(){
  var g = window;
  if (g.__aiPhoneFrameClock) return;
  var frameId = ${JSON.stringify(frameId)};
  var Real = g.Date;
  var state = { offset: ${cleanOffset(offsetMs)} };
  g.__aiPhoneFrameClock = state;
  function now(){ return Real.now() + state.offset; }
  var Virtual = new Proxy(Real, {
    construct: function(target, args, newTarget){
      var finalArgs = args.length === 0 ? [now()] : args;
      return Reflect.construct(target, finalArgs, newTarget === Virtual ? target : newTarget);
    },
    apply: function(target){ return new target(now()).toString(); },
    get: function(target, prop){
      if (prop === 'now') return now;
      return Reflect.get(target, prop, target);
    }
  });
  try { Object.defineProperty(Real.prototype, 'constructor', { value: Virtual, writable: true, configurable: true }); } catch (e) {}
  g.Date = Virtual;
  g.addEventListener('message', function(event){
    var data = event.data;
    if (!data || event.source !== g.parent) return;
    if (data.source !== ${JSON.stringify(FRAME_HOST_SOURCE)} || data.frameId !== frameId || data.type !== ${JSON.stringify(FRAME_CLOCK_MESSAGE_TYPE)}) return;
    var next = Number(data.offset);
    if (isFinite(next)) state.offset = next;
  });
})();
</script>`;
}

/** The message the host posts to a frame when the clock changes while the app is open. */
export function buildFrameClockMessage(frameId: string, offsetMs: number) {
  return {
    source: FRAME_HOST_SOURCE,
    type: FRAME_CLOCK_MESSAGE_TYPE,
    frameId,
    offset: cleanOffset(offsetMs),
  };
}
