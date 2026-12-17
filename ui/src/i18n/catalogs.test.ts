import { describe, expect, it } from "vitest";
import { APP_LOCALE_LABELS, APP_LOCALES, englishAppMessages, getAppMessages } from "./catalogs";

describe("app message catalogs", () => {
  it("provides every app message in each supported locale", () => {
    for (const locale of APP_LOCALES) {
      const messages = getAppMessages(locale);
      for (const id of Object.keys(englishAppMessages)) {
        expect(messages[id], `${locale}:${id}`).toBeTruthy();
      }
    }
  });

  it("provides a native label for every language option", () => {
    expect(Object.keys(APP_LOCALE_LABELS)).toEqual(APP_LOCALES);
    expect(APP_LOCALE_LABELS).toEqual({
      en: "English",
      es: "Español",
      fr: "Français",
      zh: "中文",
    });
  });

  it("compiles interpolated messages with their argument tokens", () => {
    const messages = getAppMessages("es");
    expect(messages["apply.slug.available"]).toEqual(expect.any(Array));
    expect(messages["apply.slug.available"]).toContainEqual(["hostname"]);
  });
});
