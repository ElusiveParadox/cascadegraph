import { useRef, type ChangeEvent, type ClipboardEvent, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { CODE_LENGTH, codeCharacters, type SecretCode } from "@/lib/secret-code";

const MASK = "*";

/** One box per character. A box only ever holds `*`; the character goes to `code`. */
export function CodeBoxes({ code, filled, onChange }: { code: SecretCode; filled: boolean[]; onChange: (filled: boolean[]) => void }) {
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const focus = (at: number) => boxes.current[Math.max(0, Math.min(at, CODE_LENGTH - 1))]?.focus();

  const type = (at: number, text: string) => {
    const written = code.write(at, text);
    if (!written) return;
    onChange(code.filled());
    focus(at + written);
  };
  const erase = (at: number) => {
    if (at < 0) return;
    code.erase(at);
    onChange(code.filled());
    focus(at);
  };

  // Stopping the key here keeps the character out of the box altogether.
  const keyDown = (at: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Backspace") erase(filled[at] ? at : at - 1);
    else if (e.key === "Delete") erase(at);
    else if (e.key === "ArrowLeft") focus(at - 1);
    else if (e.key === "ArrowRight") focus(at + 1);
    else if (e.key.length === 1) type(at, e.key);
    else return;
    e.preventDefault();
  };
  // Phone keyboards do not report which key was pressed, so mask what arrived at once.
  const change = (at: number) => (e: ChangeEvent<HTMLInputElement>) => {
    const { value } = e.target;
    e.target.value = filled[at] ? MASK : "";
    if (value === "") erase(at);
    else type(at, value.replaceAll(MASK, ""));
  };
  const paste = (at: number) => (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text");
    type(codeCharacters(text).length >= CODE_LENGTH ? 0 : at, text);
  };

  return (
    <div role="group" aria-label="12-character code" className="grid max-w-xl grid-cols-6 gap-1.5 sm:grid-cols-12">
      {filled.map((isFilled, at) => (
        <Input
          key={at}
          ref={(box) => { boxes.current[at] = box; }}
          value={isFilled ? MASK : ""}
          onKeyDown={keyDown(at)}
          onChange={change(at)}
          onPaste={paste(at)}
          onDrop={(e) => e.preventDefault()}
          onFocus={(e) => e.target.select()}
          autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
          aria-label={`Code character ${at + 1} of ${CODE_LENGTH}`}
          className="num h-11 min-w-0 px-0 text-center text-lg"
          data-testid={`input-login-code-${at}`}
        />
      ))}
    </div>
  );
}
