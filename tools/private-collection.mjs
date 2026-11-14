/** No discovery or reads are performed unless the owner explicitly opts in. */
export function privateCollectionEnabled(env = process.env) {
  return env.AAAVS_PRIVATE_COLLECTION === '1';
}
export function privateCollectionUnavailable(label) {
  console.log(`SKIPPED private collection: ${label} (set AAAVS_PRIVATE_COLLECTION=1 for checks that need the development corpus)`);
  if (process.env.AAAVS_REQUIRE_PRIVATE_COLLECTION === '1') throw Error(`AAAVS_REQUIRE_PRIVATE_COLLECTION=1: ${label}`);
}
