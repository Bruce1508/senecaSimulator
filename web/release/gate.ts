/** The decisions of `npm run release:check` and `release:preflight`, apart from the files they are read from. */

export interface PackageRecord {
  readonly inventory_sha256: string;
  readonly source_sha256: string;
}

export interface Evidence {
  /** The inventory of the package these results are about. */
  readonly candidate: string;
  readonly gates: Readonly<Record<string, { readonly status: string; readonly note: string }>>;
}

const GATES = "ABCDEFGHI";
const MET: readonly string[] = ["PASS", "N/A", "PENDING DEPLOYMENT"];

/** Why the folder and the source here now are not the ones `record` was written for. */
export function staleProblems(record: PackageRecord, inventory: string, source: string): string[] {
  const problems: string[] = [];
  if (inventory !== record.inventory_sha256)
    problems.push("the folder is not the package release-inventory.json lists");
  if (source !== record.source_sha256)
    problems.push("the source changed since this package was built: run npm run release:build");
  return problems;
}

/** What only the owner can give and has not: an address, and a result for every gate on this very package. */
export function ownerProblems(
  address: string | undefined,
  evidence: Evidence | undefined,
  inventory: string,
): string[] {
  const problems: string[] = [];
  if (address === undefined)
    problems.push(
      "no address: set origin in release/site.json, then build again for its preview tags",
    );
  if (evidence === undefined)
    return [...problems, "no evidence: data/release/5.2/review/gates.json does not exist"];
  if (evidence.candidate !== inventory)
    problems.push(
      `gates.json is about another package (${evidence.candidate}): check this one and record its results`,
    );
  const gates = Object.entries(evidence.gates);
  for (const letter of GATES)
    if (!gates.some(([gate]) => gate.startsWith(`${letter} `)))
      problems.push(`gate ${letter} has no result in gates.json`);
  for (const [gate, { status, note }] of gates)
    if (!MET.includes(status)) problems.push(`gate ${gate} is ${status}: ${note}`);
  return problems;
}
