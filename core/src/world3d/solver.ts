/**
 * Heights that are solved together: each wants to be somewhere, and rules
 * between them say how far apart they may be.
 *
 * Heights can be tied (`tie`) so that they move as one, which is how joints
 * and platforms stay in one piece.
 */

/** Yields to the browser so the window can redraw */
export const pause = () => new Promise<void>((resolve) => setTimeout(resolve));

/** Stop when nothing moves by more than this, in metres */
const SETTLED = 0.0004;
const MAX_ROUNDS = 1500;

export class HeightSolver {
  /** Each height hangs off another one, a fixed distance above it; roots hang off themselves */
  private parent: number[] = [];
  private above: number[] = [];

  private wanted: number[] = [];
  private weight: number[] = [];
  private lowest: number[] = [];
  private highest: number[] = [];

  // Rules: sum(coefficient * height) >= bound, stored one after the other
  private ruleHeights: number[] = [];
  private ruleCoefficients: number[] = [];
  private ruleStart: number[] = [0];
  private ruleBound: number[] = [];
  private ruleGive: number[] = [];

  private solved = new Float64Array(0);

  add(): number {
    const id = this.parent.length;
    this.parent.push(id);
    this.above.push(0);
    this.wanted.push(0);
    this.weight.push(0);
    this.lowest.push(-Infinity);
    this.highest.push(Infinity);
    return id;
  }

  private root(id: number): number {
    const { parent, above } = this;
    let root = id;
    let offset = 0;
    while (parent[root] !== root) {
      offset += above[root];
      root = parent[root];
    }
    while (parent[id] !== root) {
      const next = parent[id];
      const step = above[id];
      parent[id] = root;
      above[id] = offset;
      offset -= step;
      id = next;
    }
    return root;
  }

  private offset(id: number): number {
    return this.root(id) === id ? 0 : this.above[id];
  }

  /** From now on, height(b) = height(a) + difference. Call before `want` and `limit`. */
  tie(a: number, b: number, difference: number): void {
    const rootA = this.root(a);
    const offsetA = this.offset(a);
    const rootB = this.root(b);
    const offsetB = this.offset(b);
    if (rootA === rootB) return;
    this.parent[rootB] = rootA;
    this.above[rootB] = offsetA + difference - offsetB;
  }

  want(id: number, height: number, weight: number): void {
    const root = this.root(id);
    this.wanted[root] += weight * (height - this.offset(id));
    this.weight[root] += weight;
  }

  keepBelow(id: number, height: number): void {
    const root = this.root(id);
    this.highest[root] = Math.min(this.highest[root], height - this.offset(id));
  }

  keepAbove(id: number, height: number): void {
    const root = this.root(id);
    this.lowest[root] = Math.max(this.lowest[root], height - this.offset(id));
  }

  /** sum(coefficient * height) >= bound. The smaller `give`, the firmer the rule. */
  rule(ids: number[], coefficients: number[], bound: number, give: number): void {
    const terms = new Map<number, number>();
    ids.forEach((id, i) => {
      const root = this.root(id);
      terms.set(root, (terms.get(root) ?? 0) + coefficients[i]);
      bound -= coefficients[i] * this.offset(id);
    });
    let any = false;
    for (const [root, coefficient] of terms) {
      if (Math.abs(coefficient) <= 1e-12) continue;
      this.ruleHeights.push(root);
      this.ruleCoefficients.push(coefficient);
      any = true;
    }
    if (!any) return;
    this.ruleStart.push(this.ruleHeights.length);
    this.ruleBound.push(bound);
    this.ruleGive.push(give);
  }

  /** Turns `keepBelow` and `keepAbove` into rules */
  addLimits(give: number): void {
    for (let id = 0; id < this.parent.length; id++) {
      if (this.parent[id] !== id) continue;
      if (this.highest[id] < Infinity) this.rule([id], [-1], -this.highest[id], give);
      if (this.lowest[id] > -Infinity) this.rule([id], [1], this.lowest[id], give);
    }
  }

  /**
   * Hildreth's method: put one rule right at a time until nothing moves. Most
   * of a network settles at once, but long tunnels under hills take thousands
   * of passes, so between full passes only the rules around track that is still
   * moving are visited.
   */
  async solve(onProgress: (fraction: number) => void): Promise<void> {
    const heights = this.parent.length;
    const rules = this.ruleBound.length;
    const mobility = new Float64Array(heights);
    const z = new Float64Array(heights);
    for (let id = 0; id < heights; id++) {
      if (this.parent[id] !== id) continue;
      mobility[id] = 1 / Math.max(this.weight[id], 1e-3);
      z[id] = this.weight[id] > 0 ? this.wanted[id] / this.weight[id] : 0;
    }

    const members = Int32Array.from(this.ruleHeights);
    const coefficients = Float64Array.from(this.ruleCoefficients);
    const start = Int32Array.from(this.ruleStart);
    const bound = Float64Array.from(this.ruleBound);
    const give = Float64Array.from(this.ruleGive);
    const pressure = new Float64Array(rules);
    const stiffness = new Float64Array(rules);
    for (let r = 0; r < rules; r++) {
      stiffness[r] = give[r];
      for (let q = start[r]; q < start[r + 1]; q++) {
        stiffness[r] += coefficients[q] * coefficients[q] * mobility[members[q]];
      }
    }

    // The rules each height appears in
    const rulesStart = new Int32Array(heights + 1);
    for (const id of members) rulesStart[id + 1]++;
    for (let id = 0; id < heights; id++) rulesStart[id + 1] += rulesStart[id];
    const rulesOf = new Int32Array(members.length);
    const next = rulesStart.slice();
    for (let r = 0; r < rules; r++) {
      for (let q = start[r]; q < start[r + 1]; q++) rulesOf[next[members[q]]++] = r;
    }

    const everything = Int32Array.from({ length: rules }, (_, r) => r);
    const moved = new Float64Array(heights);
    const marked = new Uint8Array(rules);
    const maxWork = rules * 30000;
    let active = everything;
    let work = 0;

    for (let round = 0; round < MAX_ROUNDS && work < maxWork; round++) {
      const full = round % 6 === 0;
      if (full) active = everything;
      const passes = full ? 8 : 120;
      let largest = 0;
      for (let pass = 0; pass < passes; pass++) {
        if (pass === passes - 1) moved.fill(0);
        largest = 0;
        const backwards = pass & 1;
        const count = active.length;
        for (let u = 0; u < count; u++) {
          const r = active[backwards ? count - 1 - u : u];
          const from = start[r];
          const to = start[r + 1];
          let shortfall = bound[r] - give[r] * pressure[r];
          for (let q = from; q < to; q++) shortfall -= coefficients[q] * z[members[q]];
          let change = (1.7 * shortfall) / stiffness[r];
          if (pressure[r] + change < 0) change = -pressure[r];
          if (change === 0) continue;
          pressure[r] += change;
          for (let q = from; q < to; q++) {
            const id = members[q];
            const step = change * coefficients[q] * mobility[id];
            const size = Math.abs(step);
            z[id] += step;
            if (size > largest) largest = size;
            if (size > moved[id]) moved[id] = size;
          }
        }
        work += count;
        if (largest < SETTLED) break;
      }
      if (full && largest < SETTLED) break;

      // Next: the rules on heights that moved in the last pass, and their neighbours
      marked.fill(0);
      let count = 0;
      const mark = (id: number) => {
        for (let q = rulesStart[id]; q < rulesStart[id + 1]; q++) {
          if (marked[rulesOf[q]]) continue;
          marked[rulesOf[q]] = 1;
          count++;
        }
      };
      for (let id = 0; id < heights; id++) {
        if (moved[id] <= SETTLED) continue;
        mark(id);
        for (let q = rulesStart[id]; q < rulesStart[id + 1]; q++) {
          const r = rulesOf[q];
          for (let e = start[r]; e < start[r + 1]; e++) if (members[e] !== id) mark(members[e]);
        }
      }
      if (!count) {
        round = Math.floor(round / 6) * 6 + 5; // straight on to the next full pass
        continue;
      }
      active = new Int32Array(count);
      count = 0;
      for (let r = 0; r < rules; r++) if (marked[r]) active[count++] = r;
      onProgress(Math.min(0.99, Math.max(round / MAX_ROUNDS, work / maxWork)));
      await pause();
    }
    this.solved = z;
  }

  height(id: number): number {
    return this.solved[this.root(id)] + this.offset(id);
  }
}
