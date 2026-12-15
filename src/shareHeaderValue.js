/** Encode potentially non-ASCII metadata for HTTP headers accepted by Figma's iframe fetch. */
function encodeShareHeaderValue(value) {
  return `utf8:${encodeURIComponent(String(value))}`;
}

module.exports = { encodeShareHeaderValue };
