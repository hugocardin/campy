import { notFound } from "next/navigation";

/** Unknown locale-matched URLs render the styled `not-found.tsx`. */
export default function CatchAllPage() {
  notFound();
}
