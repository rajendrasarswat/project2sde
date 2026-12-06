import { describe, expect, it } from 'vitest';
import { ClickBatcher, clickFromRequest } from '../src/services/clicks.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeQueue() {
  return {
    jobs: [],
    async add(name, data) {
      this.jobs.push({ name, data });
    },
  };
}

describe('clickFromRequest', () => {
  it('extracts referrer host, device, browser and OS without storing the IP', () => {
    const click = clickFromRequest(
      {
        ip: '1.2.3.4',
        headers: {
          'user-agent':
            'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
          referer: 'https://www.linkedin.com/feed/update/123',
        },
      },
      'link1',
      new Date('2026-12-01T10:00:00Z'),
    );
    expect(click).toMatchObject({
      link: 'link1',
      at: '2026-12-01T10:00:00.000Z',
      referrer: 'linkedin.com',
      device: 'mobile',
      browser: 'Chrome',
      os: 'Android',
    });
    expect(click._id).toMatch(/^[0-9a-f]{24}$/);
    expect(JSON.stringify(click)).not.toContain('1.2.3.4');
  });

  it('labels missing referrers as direct and crawlers as bots', () => {
    const click = clickFromRequest({ headers: { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' } }, 'l');
    expect(click.referrer).toBe('direct');
    expect(click.device).toBe('bot');
  });
});

describe('ClickBatcher', () => {
  it('turns many clicks into a few queue jobs (size-triggered)', async () => {
    const queue = fakeQueue();
    const batcher = new ClickBatcher({ queue, batchSize: 100, flushMs: 10_000 });
    for (let i = 0; i < 1000; i += 1) batcher.record({ n: i });
    await batcher.close();
    expect(queue.jobs).toHaveLength(10);
    expect(queue.jobs.every((j) => j.data.events.length === 100)).toBe(true);
  });

  it('flushes a partial batch after flushMs', async () => {
    const queue = fakeQueue();
    const batcher = new ClickBatcher({ queue, batchSize: 100, flushMs: 30 });
    batcher.record({ n: 1 });
    batcher.record({ n: 2 });
    expect(queue.jobs).toHaveLength(0);
    await sleep(60);
    expect(queue.jobs).toHaveLength(1);
    expect(queue.jobs[0].data.events).toHaveLength(2);
  });

  it('does not lose clicks on shutdown', async () => {
    const queue = fakeQueue();
    const batcher = new ClickBatcher({ queue, batchSize: 100, flushMs: 10_000 });
    for (let i = 0; i < 42; i += 1) batcher.record({ n: i });
    await batcher.close();
    expect(queue.jobs.flatMap((j) => j.data.events)).toHaveLength(42);
  });

  it('keeps serving if the queue is down (analytics are best-effort)', async () => {
    const errors = [];
    const batcher = new ClickBatcher({
      queue: { add: async () => Promise.reject(new Error('redis down')) },
      batchSize: 2,
      onError: (e) => errors.push(e.message),
    });
    batcher.record({});
    batcher.record({});
    await batcher.close();
    expect(errors).toEqual(['redis down']);
  });
});
