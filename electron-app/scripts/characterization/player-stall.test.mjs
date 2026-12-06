import assert from "node:assert/strict";
import test from "node:test";

const { trackStall, STALL_AFTER_MS } = await import("../../src/player-controls/stall.ts");

function run(samples) {
  let clock = null;
  return samples.map(([at, state]) => {
    const step = trackStall(clock, state, at);
    clock = step.clock;
    return step.waiting;
  });
}

test("playing with the clock standing still shows the spinner, moving again hides it", () => {
  const waiting = run([
    [0, { time: 10 }], [250, { time: 10.25 }], [500, { time: 10.25 }],
    [500 + STALL_AFTER_MS + 300, { time: 10.25 }], [2000, { time: 10.5 }],
  ]);
  assert.deepEqual(waiting, [false, false, false, true, false]);
});

test("a pause is never shown as buffering; mpv's own buffering always is", () => {
  assert.deepEqual(run([[0, { time: 5, paused: true }], [5000, { time: 5, paused: true }]]), [false, false]);
  assert.deepEqual(run([[0, { time: 5, buffering: true }]]), [true]);
  assert.deepEqual(run([[0, { time: 90 }], [5000, { time: 90, eofReached: true }]]), [false, false]);
});
