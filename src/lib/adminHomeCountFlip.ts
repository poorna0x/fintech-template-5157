let generation = 0;
let playedGeneration = -1;

/** Replay the homepage count flip after an explicit admin refresh. */
export function bumpAdminHomeCountFlip(): void {
  generation += 1;
}

export function shouldPlayAdminHomeCountFlip(): boolean {
  return playedGeneration !== generation;
}

export function markAdminHomeCountFlipPlayed(): void {
  playedGeneration = generation;
}
