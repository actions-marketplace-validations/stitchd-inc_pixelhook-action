/**
 * Query values can be secrets, for example the bypass token of a protected preview deployment. Logs, pull request
 * comments and artifacts of a public repository are public, so the values of `?a=1&b=2` are left out there, also
 * after `#`. The names stay.
 */
const hideValues = (url: string) =>
  url.replace(/\/\/[^/?#@]*@/, "//REDACTED@").replace(/([?&#][^=&#]*)=[^&#]+/g, "$1=REDACTED");

/** Text with the query values of every web address in it left out. */
export const publicText = (text: string) => text.replace(/https?:\/\/[^\s"'<>`]+/gi, hideValues);
