/**
 * Holds approval decisions that are waiting on a phone.
 *
 * DSH asks for permission through a hook that expects an answer in return — the tool
 * call is suspended until someone says yes or no. The phone is not in that call stack,
 * so the plugin parks a promise here, shows a card, and resolves the promise when the
 * decision comes back over the bridge.
 *
 * Two things must never leak: a promise that nobody ever settles (the turn would hang
 * forever) and a decision delivered after the fact (it would answer the wrong card).
 * So every waiter is either resolved, rejected by timeout, or cancelled with its turn.
 */

/** Outcomes DSH understands for an approval. */
export const APPROVAL_OUTCOMES = Object.freeze(["allowed-once", "rejected", "cancelled", "unavailable"]);

export function normalizeApprovalOutcome(value) {
  return APPROVAL_OUTCOMES.includes(value) ? value : "rejected";
}

export class ApprovalBroker {
  #waiters = new Map();

  constructor({ now = () => Date.now(), timeoutMs = 5 * 60_000 } = {}) {
    this.now = now;
    this.timeoutMs = timeoutMs;
  }

  get size() {
    return this.#waiters.size;
  }

  has(id) {
    return this.#waiters.has(id);
  }

  /**
   * Wait for the decision on `id`.
   *
   * Resolves with one of {@link APPROVAL_OUTCOMES}. A timeout resolves as `cancelled`
   * rather than `rejected`: nobody declined, the chance simply expired, and the turn
   * should say that instead of claiming the user refused.
   */
  wait(id, { signal } = {}) {
    if (this.#waiters.has(id)) throw new Error(`approval ${id} is already pending`);
    return new Promise((resolve) => {
      const finish = (outcome) => {
        const waiter = this.#waiters.get(id);
        if (!waiter) return;
        this.#waiters.delete(id);
        clearTimeout(waiter.timer);
        if (signal && waiter.onAbort) signal.removeEventListener("abort", waiter.onAbort);
        resolve(normalizeApprovalOutcome(outcome));
      };
      const waiter = {
        timer: setTimeout(() => finish("cancelled"), this.timeoutMs),
        resolve: finish,
      };
      if (typeof waiter.timer.unref === "function") waiter.timer.unref();
      if (signal) {
        if (signal.aborted) {
          clearTimeout(waiter.timer);
          resolve("cancelled");
          return;
        }
        waiter.onAbort = () => finish("cancelled");
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.#waiters.set(id, waiter);
    });
  }

  /** Deliver a decision. False when the card is gone (already answered or expired). */
  resolve(id, outcome) {
    const waiter = this.#waiters.get(id);
    if (!waiter) return false;
    waiter.resolve(outcome);
    return true;
  }

  cancel(id) {
    return this.resolve(id, "cancelled");
  }

  cancelAll() {
    for (const id of [...this.#waiters.keys()]) this.cancel(id);
  }
}
