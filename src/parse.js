const NEEDS_REVIEW = /^[ \t]*needs_review[ \t]*=[ \t]*true[ \t]*(#.*)?$/;
const OVERRIDE_HEADER = /^\s*\[\[vuln\.providers\.nvd\.products\.override\.([\w-]+)\]\]\s*$/;
const AFFECTED_HEADER = /^\s*\[\[vuln\.providers\.nvd\.products\.override\.[\w-]+\.affected\]\]\s*$/;
const VERSION_HEADER = /^\s*\[vuln\.providers\.nvd\.products\.override\.[\w-]+\.affected\.version\]\s*$/;
const ANY_HEADER = /^\s*\[/;
const KV = /^\s*([\w-]+)\s*=\s*(.*?)\s*$/;

const unquote = (v) => v.replace(/^"(.*)"$/, "$1");

/**
 * Returns null when the file has no needs_review = true line, otherwise
 * { line, products: [{vendor, product}], simple, reason }.
 */
function analyze(text) {
  const lines = text.split(/\r?\n/);
  let reviewLine = -1;
  const products = [];
  const versions = []; // key sets, one per affected.version section
  let section = "";
  let curProduct = null;
  let curVersion = null;

  lines.forEach((raw, i) => {
    if (reviewLine < 0 && NEEDS_REVIEW.test(raw)) {
      reviewLine = i;
      return;
    }
    if (ANY_HEADER.test(raw)) {
      curVersion = null;
      curProduct = null;
      if (OVERRIDE_HEADER.test(raw)) {
        section = "override";
        curProduct = {};
        products.push(curProduct);
      } else if (AFFECTED_HEADER.test(raw)) {
        section = "affected";
      } else if (VERSION_HEADER.test(raw)) {
        section = "version";
        curVersion = new Set();
        versions.push(curVersion);
      } else {
        section = "other";
      }
      return;
    }
    const m = KV.exec(raw);
    if (!m) return;
    if (section === "override" && curProduct && (m[1] === "vendor" || m[1] === "product")) {
      curProduct[m[1]] = unquote(m[2]);
    } else if (section === "version" && curVersion) {
      curVersion.add(m[1]);
    }
  });

  if (reviewLine < 0) return null;

  let simple = false;
  let reason = "";
  if (versions.length !== 1) {
    reason = `${versions.length} affected version sections`;
  } else if (!versions[0].has("less_than")) {
    reason = "no less_than";
  } else if (versions[0].has("less_than_or_equal") || versions[0].has("equal") || versions[0].has("equals")) {
    reason = "has less_than_or_equal/equals";
  } else {
    simple = true;
  }

  const named = products.filter((p) => p.vendor && p.product);
  return {
    line: reviewLine,
    products: named.length ? named : [{ vendor: "(unknown)", product: "(unknown)" }],
    simple,
    reason,
  };
}

module.exports = { analyze, NEEDS_REVIEW };
