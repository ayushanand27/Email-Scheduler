/** Remove HTML tags. Repeats until nothing changes, so nested input like "<<b>script>" cannot leave a tag behind. */
function stripTags(input: string): string {
  let text = input;
  let previous: string;
  do {
    previous = text;
    text = text.replace(/<[^>]+>/g, "");
  } while (text !== previous);
  return text;
}

/** Turn the editor's HTML into readable plain text (for the text/plain mail part and search). */
export function htmlToText(html: string): string {
  return stripTags(
    html
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, "\n")
      .replace(/<li[^>]*>/gi, "• ")
  )
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
