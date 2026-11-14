const EXPECTED_AVS_COUNT = 7;

/**
 * The AVS rows of a release catalog are exactly the seven allowlisted presets plus, when given, exactly the remastered set
 * (assets/remastered/manifest.json). Nothing else may carry kind `avs`.
 */
export function assertExactAvsCatalogIdentities(rows, allowedHashes, remasteredHashes = []) {
  if (!Array.isArray(rows) || !Array.isArray(allowedHashes) || !Array.isArray(remasteredHashes)) throw new Error('AVS catalog rows and allowlist hashes must be arrays');
  if (allowedHashes.length !== EXPECTED_AVS_COUNT || new Set(allowedHashes).size !== EXPECTED_AVS_COUNT) {
    throw new Error(`AVS allowlist must contain exactly ${EXPECTED_AVS_COUNT} unique hashes`);
  }
  if (new Set(remasteredHashes).size !== remasteredHashes.length || remasteredHashes.some(hash => allowedHashes.includes(hash))) throw new Error('Remastered hashes must be unique and distinct from the allowlist');
  const avsRows = rows.filter(row => row?.kind === 'avs');
  const remastered = new Set(remasteredHashes);
  const bundled = avsRows.filter(row => !remastered.has(row.sha256)), remasteredRows = avsRows.filter(row => remastered.has(row.sha256));
  const actualHashes = bundled.map(row => row.sha256);
  if (actualHashes.length !== EXPECTED_AVS_COUNT) throw new Error(`Expected ${EXPECTED_AVS_COUNT} AVS catalog rows, found ${actualHashes.length}`);
  if (new Set(actualHashes).size !== EXPECTED_AVS_COUNT) throw new Error('AVS catalog SHA identities must be unique');
  const expected = [...allowedHashes].sort(), actual = [...actualHashes].sort();
  if (actual.some((hash, index) => hash !== expected[index])) throw new Error('AVS catalog SHA identities do not exactly match the seven-item allowlist');
  if (remasteredRows.length !== remasteredHashes.length || new Set(remasteredRows.map(row => row.sha256)).size !== remasteredHashes.length) throw new Error('Remastered catalog rows do not exactly match the remastered manifest');
  return actualHashes;
}
