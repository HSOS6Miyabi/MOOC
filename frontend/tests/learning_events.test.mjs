import assert from 'node:assert/strict';
import test from 'node:test';
import {LearningEvents} from '../src/lib/learningEvents.ts';
import {randomUuid} from '../src/lib/uuid.ts';

function fixture(send) {
  const events = [];
  let id = 0;
  const queue = new LearningEvents(3, async event => {
    events.push(structuredClone(event));
    await send?.(event, events.length);
  }, () => `event-${++id}`);
  return {queue, events};
}

test('confirmation waits for the current learning request and sends a new event', async () => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const {queue, events} = fixture(async (_, count) => { if (count === 1) await blocked; });
  queue.addSeconds(15);
  const first = queue.flush(0);
  await Promise.resolve();
  const confirmed = queue.flush(0, true);
  await queue.flush(0);
  assert.equal(events.length, 1);
  release();
  await Promise.all([first, confirmed]);
  assert.deepEqual(events.map(event => [event.event_id, event.confirm, event.active_seconds]), [
    ['event-1', false, 15], ['event-2', true, 0],
  ]);
});

test('retry preserves the identifier and payload after a lost response', async () => {
  const {queue, events} = fixture(async (_, count) => { if (count === 1) throw new Error('lost response'); });
  queue.addSeconds(10);
  queue.addRange(0, 10);
  await assert.rejects(queue.flush(10), /lost response/);
  queue.addSeconds(5);
  queue.addRange(10, 15);
  await queue.flush(15);
  assert.deepEqual(events[1], events[0]);
  assert.notEqual(events[2].event_id, events[0].event_id);
  assert.equal(events[2].active_seconds, 5);
  assert.deepEqual(events[2].ranges, [[10, 15]]);
});

test('a confirmation survives a failure while retrying an earlier event', async () => {
  const {queue, events} = fixture(async (_, count) => { if (count < 3) throw new Error('offline'); });
  await assert.rejects(queue.flush(0), /offline/);
  await assert.rejects(queue.flush(0, true), /offline/);
  await queue.flush(0);
  assert.deepEqual(events.slice(0, 3).map(event => event.event_id), ['event-1', 'event-1', 'event-1']);
  assert.equal(events[3].confirm, true);
});

test('a lost confirmation response is retried without creating another confirmation', async () => {
  const {queue, events} = fixture(async (_, count) => { if (count === 1) throw new Error('lost response'); });
  await assert.rejects(queue.flush(0, true), /lost response/);
  await queue.flush(0, true);
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], events[1]);
});

test('activity and ranges remain bounded and cleanup saves the latest position', async () => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const {queue, events} = fixture(async (_, count) => { if (count === 1) await blocked; });
  queue.addSeconds(60);
  for (let i = 0; i < 40; i++) queue.addRange(i * 2, i * 2 + 1);
  const first = queue.flush(1);
  await Promise.resolve();
  queue.addSeconds(4);
  queue.addRange(100, 102);
  const final = queue.flush(102, false, true);
  release();
  await Promise.all([first, final]);
  assert.equal(events[0].active_seconds, 30);
  assert.equal(events[0].ranges.length, 32);
  assert.equal(events[1].last_position, 102);
  assert.deepEqual(events[1].ranges, [[100, 102]]);
});

test('learning and editor identifiers work without secure-context randomUUID', async t => {
  const webCrypto = globalThis.crypto;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues: webCrypto.getRandomValues.bind(webCrypto) },
  });
  t.after(() => Object.defineProperty(globalThis, 'crypto', descriptor));
  assert.equal(typeof crypto.randomUUID, 'undefined');
  const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const identifiers = Array.from({ length: 1000 }, () => randomUuid());
  assert.ok(identifiers.every(id => pattern.test(id)));
  assert.equal(new Set(identifiers).size, identifiers.length);
  const events = [];
  const queue = new LearningEvents(3, async event => { events.push(event); });
  queue.addSeconds(5);
  await queue.flush(0);
  assert.equal(events.length, 1);
  assert.match(events[0].event_id, pattern);
  assert.equal(events[0].active_seconds, 5);
});

test('idle intervals and cleanup preserve the last recorded learning activity', async () => {
  const {queue, events} = fixture();
  await queue.flush(5);
  for (let i = 0; i < 4; i++) {
    await new Promise(resolve => setImmediate(resolve));
    await queue.flush(5);
  }
  await queue.flush(5, false, true);
  assert.deepEqual(events.map(event => event.last_position), [5]);

  await queue.flush(12);
  queue.addSeconds(3);
  await queue.flush(12);
  queue.addRange(12, 14);
  await queue.flush(12);
  await queue.flush(12, true);
  assert.deepEqual(events.map(event => [event.last_position, event.active_seconds, event.ranges, event.confirm]), [
    [5, 0, [], false],
    [12, 0, [], false],
    [12, 3, [], false],
    [12, 0, [[12, 14]], false],
    [12, 0, [], true],
  ]);
});
