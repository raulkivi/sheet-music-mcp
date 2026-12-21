// Page size budget (UIP P3). Pure: the caller reads the sizes, so it is unit-tested.

/** One message per problem; empty when every page is within its limit and has one. */
export function sizeProblems(limits, sizes) {
  const problems = [];
  for (const [name, size] of Object.entries(sizes)) {
    if (!Object.hasOwn(limits, name)) problems.push(`${name} has no entry in size-budget.json`);
    else if (size > limits[name]) problems.push(`${name} is ${size} bytes, over its limit of ${limits[name]}`);
  }
  return problems;
}
