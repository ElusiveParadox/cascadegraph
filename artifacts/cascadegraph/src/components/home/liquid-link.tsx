import { type ReactNode } from "react";
import { Link } from "wouter";

/** A red, bold link that fills with liquid on hover and keyboard focus. */
export function LiquidLink({ href, testId, children }: { href: string; testId: string; children: ReactNode }) {
  return (
    <Link href={href} data-testid={testId} className="cg-liquid">
      <span className="cg-liquid-fill" aria-hidden />
      <span className="cg-liquid-label">{children}</span>
    </Link>
  );
}
