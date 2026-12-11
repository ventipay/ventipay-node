/**
 * What scripts/generate.mjs exports, for the tests that check its output.
 */
interface Operation {
  resource: string;
  name: string;
  method: string;
  route: string;
  /** True for an operation 1.x exposed that the document does not describe. */
  undocumented?: boolean;
}

export function generate(spec?: unknown): {
  /** One per method of the client. */
  operations: Operation[];
  files: Record<string, string>;
};
