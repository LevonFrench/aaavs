/** Compare one frame's candidate/baseline pixel evidence without treating missing pixels as a pass. */
export function classifyFrameIdentity({ candidateHash, baselineHash, baselineAgainHash, candidateDiff, baselineNoiseDiff }) {
  if (candidateHash === baselineHash) return 'identical';
  if (!candidateDiff || (baselineHash !== baselineAgainHash && !baselineNoiseDiff)) return 'unverified';
  const noise = baselineNoiseDiff ?? { max: 0, off: 0 };
  return candidateDiff.max > noise.max || candidateDiff.off > noise.off ? 'regression' : 'noise';
}

export function identityHasFailure(frames) {
  return frames.some((status) => status === 'regression' || status === 'unverified');
}
