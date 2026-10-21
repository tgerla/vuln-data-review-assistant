const test = require("node:test");
const assert = require("node:assert");
const { analyze } = require("../src/parse");

const record = (versions, flag = "needs_review = true") => `
[vuln]
id = "ANCHORE-2026-0001"
${flag}

[[vuln.providers.nvd.products.override.cpe]]
vendor = "acme"
product = "widget"

[[vuln.providers.nvd.products.override.cpe.affected]]
${versions.map((v) => `[vuln.providers.nvd.products.override.cpe.affected.version]\n${v}`).join("\n")}
`;

test("returns null when not flagged", () => {
  assert.strictEqual(analyze(record(['less_than = "1.0"'], "")), null);
  assert.strictEqual(analyze(record(['less_than = "1.0"'], "needs_review = false")), null);
});

test("single less_than is simple", () => {
  const info = analyze(record(['less_than = "1.0"']));
  assert.strictEqual(info.simple, true);
  assert.strictEqual(info.line, 3);
  assert.deepStrictEqual(info.products, [{ vendor: "acme", product: "widget" }]);
});

test("non-simple reasons", () => {
  assert.strictEqual(analyze(record(['less_than = "1.0"', 'less_than = "2.0"'])).reason, "2 affected version sections");
  assert.strictEqual(analyze(record(['greater_than = "1.0"'])).reason, "no less_than");
  assert.strictEqual(
    analyze(record(['less_than = "1.0"\nless_than_or_equal = "1.0"'])).reason,
    "has less_than_or_equal/equals"
  );
});

test("unknown product when vendor/product missing", () => {
  const info = analyze("needs_review = true\n");
  assert.deepStrictEqual(info.products, [{ vendor: "(unknown)", product: "(unknown)" }]);
});
