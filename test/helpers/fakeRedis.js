// In-memory stand-in for the parts of ioredis the API uses.
export class FakeRedis {
  constructor({ down = false } = {}) {
    this.down = down;
    this.counters = new Map();
    this.ttls = new Map();
    this.lists = new Map();
  }

  #check() {
    if (this.down) throw new Error('Connection is closed.');
  }

  async ping() {
    this.#check();
    return 'PONG';
  }

  async incr(key) {
    this.#check();
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return next;
  }

  async ttl(key) {
    this.#check();
    return this.ttls.get(key) ?? -1;
  }

  async expire(key, seconds) {
    this.#check();
    this.ttls.set(key, seconds);
    return 1;
  }

  async lpush(key, value) {
    this.#check();
    const list = this.lists.get(key) ?? [];
    list.unshift(value);
    this.lists.set(key, list);
    return list.length;
  }

  async del(...keys) {
    this.#check();
    let removed = 0;
    for (const key of keys) {
      removed += Number(this.counters.delete(key));
      this.ttls.delete(key);
    }
    return removed;
  }

  async lrem(key, count, value) {
    this.#check();
    const list = this.lists.get(key) ?? [];
    const kept = list.filter((item) => item !== value);
    this.lists.set(key, kept);
    return list.length - kept.length;
  }

  multi() {
    const steps = [];
    const chain = {
      incr: (key) => (steps.push(() => this.incr(key)), chain),
      ttl: (key) => (steps.push(() => this.ttl(key)), chain),
      exec: async () => {
        const out = [];
        for (const step of steps) out.push([null, await step()]);
        return out;
      },
    };
    return chain;
  }
}
