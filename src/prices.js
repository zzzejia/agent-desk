import { readFileSync } from "node:fs";

const prices = JSON.parse(readFileSync(new URL("./prices.json", import.meta.url), "utf8"));
export const checked = prices.checked;

// What one request costs at API list prices, by kind: [new text, saved for minutes, saved for an hour or more, read again, written].
// null when the model has no price here: unknown is never 0.
export function dollars(model, n) {
  const name = String(model || "").replace(/^\w+\//, "").replace(/\[\w+\]$|-20\d{6}$|-900k$/g, "");
  const price = Object.hasOwn(prices.models, name) ? prices.models[name] : null;
  if (!price) return null;
  const long = Object.entries(prices.long).find(([who, x]) => name.startsWith(who) && n[0] + n[1] + n[2] + n[3] > x[0]);
  const [side, written] = long ? long[1].slice(1) : [1, 1];
  return n.map((k, i) => (k * price[i] * (i === 4 ? written : side)) / 1e6);
}
