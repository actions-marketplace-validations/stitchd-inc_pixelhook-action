import { describe, expect, it } from "vitest";
import { publicText } from "../src/redact.js";

describe("publicText", () => {
  it.each([
    ["https://a.dev/x", "https://a.dev/x"],
    ["https://a.dev/?token=s3cret&page=2", "https://a.dev/?token=REDACTED&page=REDACTED"],
    ["https://a.dev/?token=a=b/c?d", "https://a.dev/?token=REDACTED"],
    ["https://a.dev/#/route?key=s3cret", "https://a.dev/#/route?key=REDACTED"],
    ["https://a.dev/#access_token=s3cret", "https://a.dev/#access_token=REDACTED"],
    ["https://me:s3cret@a.dev/", "https://REDACTED@a.dev/"],
    ['No answer from "https://a.dev/?t=s3cret" (a=1)', 'No answer from "https://a.dev/?t=REDACTED" (a=1)'],
  ])("%s", (text, expected) => {
    expect(publicText(text)).toBe(expected);
  });
});
