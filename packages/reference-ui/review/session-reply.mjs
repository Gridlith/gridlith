// SPDX-License-Identifier: Apache-2.0
export function displayReply(text, provider) {
  const bytes = Buffer.from(text);
  if (bytes.length <= 98304) return text;
  let end = 90 * 1024;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return (
    bytes.toString('utf8', 0, end) +
    `\n\n[Gridlith excerpt: first 90 KiB. Open the ${provider} chat for the full reply.]`
  );
}
