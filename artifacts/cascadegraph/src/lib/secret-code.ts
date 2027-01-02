// A login code as it is typed. The characters stay inside this closure: they are
// never put in the page or in React state, and only their SHA-256 is sent.
export const CODE_LENGTH = 12;

// Codes never contain 0, O, 1 or I.
const NOT_IN_CODES = /[^A-HJ-NP-Z2-9]/g;

export const codeCharacters = (text: string) => [...text.toUpperCase().replace(NOT_IN_CODES, "")];

export function createSecretCode() {
  const characters: string[] = Array(CODE_LENGTH).fill("");
  return {
    /** Which boxes hold a character. */
    filled: () => characters.map(Boolean),
    /** Writes from box `at` onwards and returns how many boxes were written. */
    write(at: number, text: string) {
      const typed = codeCharacters(text).slice(0, CODE_LENGTH - at);
      characters.splice(at, typed.length, ...typed);
      return typed.length;
    },
    erase(at: number) {
      characters[at] = "";
    },
    clear() {
      characters.fill("");
    },
    async sha256() {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(characters.join("")));
      return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    },
  };
}

export type SecretCode = ReturnType<typeof createSecretCode>;
